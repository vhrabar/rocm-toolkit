# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning follows [Semantic Versioning](https://semver.org/) as it applies to an
action: removing or renaming an input or output, dropping a supported ROCm
version, distribution or platform, or changing the install location or an
exported variable is a breaking change.

## [Unreleased]

## [1.2.1] - 2026-12-02

### Added

- **Install log and `log-file` output:** everything the step runs, with the
  full output of apt, dnf, zypper, the downloads and `tar`, is written to
  `$RUNNER_TEMP/setup-rocm-<log-file-suffix>`; `log-file` gives its path, also
  when the install fails ([#25]).
- **Failure diagnostics:** a failed install's error names the command that
  failed and adds the install context, the last 60 lines of the install log
  and, on apt and dnf, what `/var/log/apt/term.log` or `/var/log/dnf.log`
  (`dnf5.log`) gained during the step. A failing `tar` adds its last error
  line ([#25]).
- **Job summary:** every run writes one: version, flow, platform, packages or
  tarball, install location, cache hit or reuse, disk used, duration and the
  log path, or the error on failure ([#25]).
- **Debug logging:** with step debug logging on, the step explains its
  decisions: `/etc/os-release` fields and the family they matched, version
  scheme, flow, tarball family, cache use, and why an existing install was
  not reused ([#25]).

### Changed

- **`log-file-suffix`** now names the install log. It was accepted but had
  no effect ([#25]).
- **Shorter step log:** the step log shows each command, not its output,
  which goes to the install log. With step debug logging on, the output is
  shown as before ([#25]).
- **Failed commands are named:** a failing privileged command reports e.g.
  `apt-get install ... failed with exit code 100` instead of
  `The process '/usr/bin/sudo' failed with exit code 100` ([#25]).

### Fixed

- **Partial tarball after a failed download:** when the download or `tar`
  failed early, the partial copy kept for the cache could be left in
  `RUNNER_TEMP`; it is now removed after the file is closed ([#25]).

## [1.2.0] - 2026-11-28

### Added

- **`use-cache`** now works. With `use-cache: true` the step keeps the
  downloaded tarball (Windows, Linux without an AMD repo) or `.deb`/`.rpm`
  packages (apt, dnf, zypper, ROCm 7.2.x and older) in the Actions cache and
  restores them in later runs; packages are still signature-checked and
  installed. In job containers it needs `tar` and `zstd` in the image ([#24]).
- **`cache-hit` output:** `'true'` when nothing was downloaded from AMD,
  because the cache had it or ROCm was already installed ([#24]).
- **Reuse on self-hosted runners:** an existing install of the same version
  (and tarball family) is kept instead of being installed again, whatever
  `use-cache` says ([#24]).

### Changed

- **`use-cache` defaults to `false`** (was `true`, with no effect). On
  GitHub-hosted runners every flow measured slower with the cache than
  without, by a median of 6 to 17 s for the package flows and 20 to 70 s for
  the tarballs; ([#24]).

## [1.1.0] - 2026-11-20

### Added

- **Linux job containers:** the action works in bare Ubuntu and Debian
  containers that run as root and ship no `sudo`. Privileged commands run
  directly when the job is root and through `sudo` otherwise; if neither is
  possible the step fails with a clear message. Missing `ca-certificates` and
  `gpg` are installed first, and only when absent, so hosted runners are
  unaffected ([#15]).
- **Linux, RHEL 8, 9 and 10 (ROCm 10.x):** installs from AMD's RPM repository
  with dnf, in `manylinux_2_28` and other RHEL-family containers. The signing
  key is checked against the pinned fingerprint before `rpm --import`, and the
  repository is set up with `gpgcheck=1` and `repo_gpgcheck=1`. Missing
  `gnupg2` is installed first, and `gcc-c++` with ROCm, because `hipcc` needs
  it to compile and link. ROCm 7.2.x and older on RHEL fail early with a clear
  message ([#17]).
- **Linux, SLES 15 and 16, openSUSE Leap (ROCm 10.x):** installs from AMD's
  RPM repository with zypper, as root in SLES BCI and Leap containers. The
  fingerprint-checked key is imported with `rpm --import`, never
  auto-imported, and the repository file turns on `gpgcheck`, `repo_gpgcheck`
  and `pkg_gpgcheck`. `gcc-c++` is installed with ROCm, as on RHEL. ROCm 7.2.x
  and older on SLES fail early with a clear message ([#18]).
- **Linux, other distributions (ROCm 10.x):** on a distribution AMD publishes
  no package repository for (Fedora, Arch, Amazon Linux, ...), the step now
  installs AMD's Linux tarball instead of failing. It goes into
  `/opt/rocm/core-X.Y` as root, otherwise under `RUNNER_TOOL_CACHE`, so no
  root is needed. Needs glibc 2.28 or newer, and a C++ compiler and `python3`
  from the user, which the step warns about when they are missing. Includes
  the data-centre targets `gfx942`, `gfx950` and `gfx1250`. ROCm 7.2.x and
  older on such distributions fail early with a clear message ([#19]).
- **ROCm 10.2.0** on every platform: Ubuntu, Debian, RHEL and SLES from AMD's
  repositories, other Linux and Windows from the tarballs. It installs to
  `/opt/rocm/core-10.2` and `C:\rocm\core-10.2` ([#22]).

## [1.0.0] - 2026-11-18

First release.

### Added

- **Linux, ROCm 10.x:** installs from AMD's multi-arch apt repository
  (`stable.repo.amd.com`) with per-architecture packages selected by `gfx`.
  Ubuntu 22.04, 24.04 and 26.04 are tested in CI; Debian 12 and 13 are supported
  in the code but not tested. The repository signing key is checked against a
  pinned fingerprint before it is trusted.
- **Linux, ROCm 7.2.x and older:** installs through the `amdgpu-install` package
  from `repo.radeon.com` on Ubuntu 22.04 and 24.04. Versions 6.2.2, 7.0.1 and
  7.2.4 are listed; only 7.2.4 is tested. No kernel driver is installed.
- **Windows, ROCm 10.x:** installs the tarball on `windows-2022` and
  `windows-2025`, streamed into the system `tar` without a temporary file. The GPU
  target is mapped to a tarball family; several families, or `gfx: all`, use the
  `multiarch` tarball.
- **Inputs** `version`, `gfx` and `components`, plus `use-cache` and
  `log-file-suffix`, which are accepted but have no effect yet. **Outputs**
  `ROCM_PATH` and `version`. After the step `ROCM_PATH` and `HIP_PATH` are exported, the `bin`
  directory is on `PATH`, `LD_LIBRARY_PATH` includes the library directory on
  Linux, and `HIP_DEVICE_LIB_PATH` is set on Windows.
- **Strict input validation:** an invalid `version`, `gfx` or `components` value
  is rejected with a clear message before any command runs. CI asserts the
  failures.
- **CI:** every supported platform installs ROCm, runs `hipcc --version`, compiles
  a HIP program and builds a CMake project against 13 ROCm and HIP libraries
  (compile and link only; hosted runners have no GPU). A `Check dist` workflow
  keeps the committed `dist/` bundle current.

[Unreleased]: https://github.com/vhrabar/rocm-toolkit/compare/v1.2.1...HEAD
[1.2.1]: https://github.com/vhrabar/rocm-toolkit/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/vhrabar/rocm-toolkit/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/vhrabar/rocm-toolkit/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/vhrabar/rocm-toolkit/releases/tag/v1.0.0
[#15]: https://github.com/vhrabar/rocm-toolkit/issues/15
[#17]: https://github.com/vhrabar/rocm-toolkit/issues/17
[#18]: https://github.com/vhrabar/rocm-toolkit/issues/18
[#19]: https://github.com/vhrabar/rocm-toolkit/issues/19
[#22]: https://github.com/vhrabar/rocm-toolkit/issues/22
[#24]: https://github.com/vhrabar/rocm-toolkit/issues/24
[#25]: https://github.com/vhrabar/rocm-toolkit/issues/25
