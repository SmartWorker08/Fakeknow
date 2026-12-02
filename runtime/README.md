# Bundled Windows speech runtime

`whisper-1.9.2-win-x64.zip` contains Whisper.cpp CPU backends and the Vulkan backend, built from the unmodified [v1.9.2 source](https://github.com/ggml-org/whisper.cpp/tree/v1.9.2). The archive includes the upstream MIT license. Setup checks the accompanying SHA-256 and installs distinct CPU and Vulkan directories. The CPU runner does not load Vulkan. CUDA remains a separate optional upstream download.

The bundle was built with MSVC 14.44 / Visual Studio 2022 Build Tools, CMake 3.31.12, and the LunarG Vulkan SDK 1.4.363. The build uses the static Microsoft C/C++ runtime, disables OpenMP, and keeps upstream CPU feature dispatch (including its baseline x64 backend). Only the Vulkan plugin depends on the Windows Vulkan loader supplied by the graphics driver.

Setup and the host disable the optional NVIDIA cooperative-matrix-2 optimization for Vulkan on Windows. The standard Vulkan path remains enabled. This avoids an optimization associated with inconsistent transcripts during testing and does not change CPU, CUDA, or evidence matching.

To regenerate on Windows x64, install Visual Studio 2022 C++ Build Tools, put CMake on PATH, set `VULKAN_SDK`, and run:

    npm run package:whisper:windows

The packager verifies the upstream source archive and writes the new ZIP and its checksum. Re-run setup and use `npm run test:native` and the live tests before distributing. GPU testing on one vendor is not a substitute for testing the intended driver and hardware.
