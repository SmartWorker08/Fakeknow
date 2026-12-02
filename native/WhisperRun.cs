using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

// One process per analysis. Whisper initializes the model before reading stdin.
internal enum AsrBackend { Cpu, Cuda, Vulkan }

internal sealed class WhisperRun : IDisposable
{
    private static readonly string Bin = AppDomain.CurrentDomain.BaseDirectory;
    private static readonly string PackagedRuntime = Path.GetFullPath(Path.Combine(Bin, "..", "whisper-win-x64-v1"));
    // Both packaged runners and CUDA run two directories below the install root.
    // Keep Whisper's narrow path arguments ASCII even in a Unicode Windows profile.
    private static readonly string RunnerToHost = Path.Combine("..", "..", "Release");
    private const string Model = "ggml-base-q5_1.bin";
    private const string TranscriptFolder = "transcripts";
    private readonly AsrBackend backend;
    private readonly Process process;
    private readonly string output;
    private volatile bool usedGpu;
    private volatile bool gpuInitFailed;
    private bool disposed;
    public bool UsesGpu { get { return backend != AsrBackend.Cpu; } }
    public string Device { get { return "whisper.cpp " + BackendLabel(backend); } }

    public static WhisperRun StartPreferred(out string fallback)
    {
        fallback = null;
        var backend = AsrBackend.Cpu;
        int index = 0;
        string config = Path.Combine(Bin, "backend.txt");
        try
        {
            string value = File.ReadAllText(config).Trim();
            if (value.StartsWith("auto:", StringComparison.Ordinal)) value = value.Substring(5);
            string[] choice = value.Split(':');
            if (choice.Length == 2 && int.TryParse(choice[1], out index) && index >= 0 && index <= 255)
            {
                if (choice[0] == "cuda") backend = AsrBackend.Cuda;
                if (choice[0] == "vulkan") backend = AsrBackend.Vulkan;
            }
        }
        catch (FileNotFoundException) { }
        catch (IOException) { fallback = "The saved speech recognition backend could not be read."; }
        catch (UnauthorizedAccessException) { fallback = "The saved speech recognition backend could not be read."; }
        if (backend != AsrBackend.Cpu)
        {
            try { return new WhisperRun(backend, index); }
            catch (Win32Exception) { }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            fallback = BackendLabel(backend) + " could not start.";
        }
        return new WhisperRun(AsrBackend.Cpu, 0);
    }

    private static string BackendLabel(AsrBackend backend)
    {
        return backend == AsrBackend.Cuda ? "CUDA" : backend == AsrBackend.Vulkan ? "Vulkan" : "CPU";
    }

    private static string Executable(AsrBackend backend)
    {
        return backend == AsrBackend.Cuda
            ? Path.GetFullPath(Path.Combine(Bin, "..", "cuda", "Release", "whisper-cli.exe"))
            : Path.Combine(PackagedRuntime, BackendLabel(backend).ToLowerInvariant(), "whisper-cli.exe");
    }

    public WhisperRun(AsrBackend backend, int device)
    {
        this.backend = backend;
        string exe = Executable(backend);
        if (!File.Exists(exe) || !File.Exists(Path.Combine(Bin, Model)))
            throw new FileNotFoundException("The local Whisper runtime or model is missing. Run npm run setup:windows.");
        Directory.CreateDirectory(Path.Combine(Bin, TranscriptFolder));
        string file = "fakeknow-" + Guid.NewGuid().ToString("N");
        output = Path.Combine(Bin, TranscriptFolder, file);
        int threads = Math.Min(8, Math.Max(1, Environment.ProcessorCount / 2));
        process = new Process {
            StartInfo = new ProcessStartInfo {
                FileName = exe,
                WorkingDirectory = Path.GetDirectoryName(exe),
                Arguments = "-m \"" + Path.Combine(RunnerToHost, Model) + "\" -f - -of \"" +
                    Path.Combine(RunnerToHost, TranscriptFolder, file) +
                    "\" -oj -l auto -t " + threads + " -bs 1 -bo 1" + (UsesGpu ? " -dev " + device : " -ng -np"),
                UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
            }
        };
        process.StartInfo.EnvironmentVariables.Remove("GGML_BACKEND_PATH");
        process.StartInfo.EnvironmentVariables.Remove("WHISPER_ARG_DEVICE");
        // Avoid the optional NVIDIA path that produced inconsistent Windows transcriptions.
        if (backend == AsrBackend.Vulkan) process.StartInfo.EnvironmentVariables["GGML_VK_DISABLE_COOPMAT2"] = "1";
        if (UsesGpu)
        {
            string label = BackendLabel(backend);
            string selected = "whisper_backend_init_gpu: using " + label + device + " backend";
            process.ErrorDataReceived += (sender, args) => {
                if (args.Data == null) return;
                if (args.Data.Trim() == selected) usedGpu = true;
                if (args.Data.Contains("failed to initialize " + label) ||
                    args.Data.Contains("whisper_backend_init_gpu: no GPU found")) gpuInitFailed = true;
            };
        }
        try
        {
            process.Start();
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
        }
        catch { Dispose(); throw; }
    }

    public string Transcribe(byte[] pcm)
    {
        if (gpuInitFailed) throw new InvalidOperationException("The selected GPU backend did not initialize.");
        // Bound both the pipe write (model startup) and inference by one deadline.
        var duration = Stopwatch.StartNew();
        int deadline = backend == AsrBackend.Vulkan ? 25000 : UsesGpu ? 12000 : 45000;
        var write = Task.Factory.StartNew(() => WriteWave(process.StandardInput.BaseStream, pcm));
        try
        {
            if (!write.Wait(deadline) || !process.WaitForExit(Math.Max(0, deadline - (int)duration.ElapsedMilliseconds)))
                throw new TimeoutException(Device + " timed out.");
        }
        catch (AggregateException)
        {
            throw new IOException("Whisper could not read the audio.");
        }
        process.WaitForExit();
        if (process.ExitCode != 0)
            throw new InvalidOperationException(Device + " could not transcribe the audio (exit code " + process.ExitCode + "). Run npm run setup:windows to verify the local runtime.");
        if (UsesGpu && (!usedGpu || gpuInitFailed))
            throw new InvalidOperationException("The selected GPU backend did not initialize.");
        var json = new JavaScriptSerializer();
        var result = json.Deserialize<Dictionary<string, object>>(File.ReadAllText(output + ".json"));
        var words = new StringBuilder();
        foreach (object segment in (IEnumerable)result["transcription"])
            words.Append(' ').Append(((Dictionary<string, object>)segment)["text"]);
        return words.ToString().Trim();
    }

    private static void WriteWave(Stream output, byte[] pcm)
    {
        using (var writer = new BinaryWriter(output))
        {
            writer.Write(Encoding.ASCII.GetBytes("RIFF"));
            writer.Write(36 + pcm.Length);
            writer.Write(Encoding.ASCII.GetBytes("WAVEfmt "));
            writer.Write(16); writer.Write((short)1); writer.Write((short)1);
            writer.Write(16000); writer.Write(32000); writer.Write((short)2); writer.Write((short)16);
            writer.Write(Encoding.ASCII.GetBytes("data"));
            writer.Write(pcm.Length);
            writer.Write(pcm);
        }
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        try
        {
            if (!process.HasExited) { process.Kill(); process.WaitForExit(2000); }
        }
        catch (InvalidOperationException) { }
        catch (Win32Exception) { }
        finally { process.Dispose(); }
        try { File.Delete(output + ".json"); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}
