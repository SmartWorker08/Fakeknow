using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

internal static class Host
{
    private const int MaxSamples = 120 * 16000;
    private const int MaxMessage = 5500000;
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = MaxMessage };

    private static void Main()
    {
        using (var input = new BinaryReader(Console.OpenStandardInput()))
        using (var output = new BinaryWriter(Console.OpenStandardOutput()))
        {
            try
            {
                var request = ReadFrame(input);
                var first = Json.Deserialize<Dictionary<string, string>>(request);
                string mode;
                bool stream = first.TryGetValue("mode", out mode) && mode == "stream";
                // Keep one-shot requests usable by older extension builds.
                byte[] pcm = stream ? null : DecodePcm(request);
                string text, device, fallback;
                using (var run = WhisperRun.StartPreferred(out fallback))
                {
                    if (stream)
                    {
                        Send(output, new { ready = true });
                        pcm = DecodePcm(ReadFrame(input));
                    }
                    try
                    {
                        text = run.Transcribe(pcm);
                        device = run.Device;
                    }
                    catch
                    {
                        if (!run.UsesGpu) throw;
                        fallback = run.Device + " could not complete transcription.";
                        run.Dispose();
                        using (var cpu = new WhisperRun(AsrBackend.Cpu, 0))
                        {
                            text = cpu.Transcribe(pcm);
                            device = cpu.Device;
                        }
                    }
                }
                Send(output, new { ok = true, text, device, fallback });
            }
            catch (EndOfStreamException) { }
            catch (Exception error) { Send(output, new { ok = false, error = error.Message }); }
        }
    }

    private static string ReadFrame(BinaryReader input)
    {
        int size = input.ReadInt32();
        if (size < 1 || size > MaxMessage) throw new InvalidDataException("Invalid audio request.");
        byte[] bytes = input.ReadBytes(size);
        if (bytes.Length != size) throw new EndOfStreamException();
        return Encoding.UTF8.GetString(bytes);
    }

    private static byte[] DecodePcm(string request)
    {
        string encoded;
        const string prefix = "{\"pcm\":\"";
        const string suffix = "\"}";
        // The relay sends one base64 field. Skip the general JSON parser for
        // its canonical form; base64 decoding still validates the entire value.
        if (request.StartsWith(prefix, StringComparison.Ordinal) && request.EndsWith(suffix, StringComparison.Ordinal))
            encoded = request.Substring(prefix.Length, request.Length - prefix.Length - suffix.Length);
        else if (!Json.Deserialize<Dictionary<string, string>>(request).TryGetValue("pcm", out encoded))
            throw new InvalidDataException("Missing audio data.");
        byte[] pcm = Convert.FromBase64String(encoded);
        if (pcm.Length == 0 || pcm.Length % 2 != 0 || pcm.Length > MaxSamples * 2)
            throw new InvalidDataException("Invalid audio length.");
        return pcm;
    }

    private static void Send(BinaryWriter writer, object value)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(Json.Serialize(value));
        writer.Write(bytes.Length);
        writer.Write(bytes);
        writer.Flush();
    }
}
