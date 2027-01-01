# Publication candidate dependency audit, August 16, 2026

## Scope and decision

The base Python dependency audit cleared the Pikov LiveSTT source for
publication with the two VEX decisions below. The assessment covered the
source repository, the local Windows setup with Docker Desktop, and CI on
Ubuntu. It did not clear a prebuilt Docker image for distribution through
GHCR or any other registry.

The audit used `pip-audit 2.10.1` on the base dependencies exported from
[`uv.lock`](../uv.lock). With both exceptions applied, the result was
`No known vulnerabilities found, 3 ignored`. Two entries were for
`setuptools` under different environment markers. The third was for `torch`.
These results apply to the versions and environments assessed on that date.

## Findings and VEX decisions

### `setuptools 81.0.0` at runtime

| Field | Value |
|---|---|
| Identifiers | `PYSEC-2026-3447`, `CVE-2026-59890`, `GHSA-h35f-9h28-mq5c` |
| Status | `not_affected` within the audited scope |
| Justification | `vulnerable_code_not_in_execute_path` |

The [PyPA advisory for setuptools](https://raw.githubusercontent.com/pypa/advisory-database/main/vulns/setuptools/PYSEC-2026-3447.yaml)
concerns how `setuptools` processes `MANIFEST.in` rules when building an
`sdist` on macOS APFS or HFS+. [Version 83.0.0](https://github.com/pypa/setuptools/releases/tag/v83.0.0)
includes the fix.

The speech service runs in a Linux container and does not build Python
distributions. CI builds the wheel and source distribution on Ubuntu in an
isolated PEP 517 environment. The `[build-system]` section of
[`pyproject.toml`](../pyproject.toml) requires `setuptools>=83.0.0`.
PyTorch 2.11 requires a runtime version below 82. Forcing the build version
into the runtime environment would violate that constraint.

### `torch 2.11.0`

| Field | Value |
|---|---|
| Identifiers | `PYSEC-2025-194`, `CVE-2025-3000`, `GHSA-rrmf-rvhw-rf47` |
| Status | `not_affected` |
| Justification | `component_not_affected` |

The [PyPA advisory for PyTorch](https://raw.githubusercontent.com/pypa/advisory-database/main/vulns/torch/PYSEC-2025-194.yaml)
lists `last_affected: 2.6.0-NA`. Version 2.11.0 is newer. The audit classified
the finding as a false positive because of how `pip-audit 2.10.1` interpreted
the nonstandard version suffix. See the [original PyTorch report](https://github.com/pytorch/pytorch/issues/149623).

## Reproduce the audit

Run these commands from the repository root at the audited revision.

```powershell
uv export --format requirements-txt --no-dev --no-emit-project --no-hashes `
  --output-file audit-requirements.txt

uvx --python 3.12 --from pip-audit==2.10.1 pip-audit `
  --requirement audit-requirements.txt `
  --no-deps `
  --progress-spinner off `
  --ignore-vuln PYSEC-2025-194 `
  --ignore-vuln PYSEC-2026-3447
```

Keep this record with the exceptions. Reassess them if the PyTorch version,
build platform, build backend, or use of `setuptools` changes. The lockfile
contains multiple versions selected by platform and extras. These decisions
do not automatically apply to every combination.

## Release controls

1. [CI](../.github/workflows/ci.yml) builds the wheel and `sdist` with
   PEP 517 build isolation and `setuptools>=83.0.0`.
2. Ordinary branch pushes and pull requests do not publish images.
   [docker-image.yml](../.github/workflows/docker-image.yml) runs when a
   release is published. [publish-docker.yml](../.github/workflows/publish-docker.yml)
   runs on pushes of tags matching `v*`. Both also support manual runs.
   The source publication review created no tag, GitHub Release, or GHCR image.
3. The [conference profile](../compose.conference.local.yml) publishes only
   on `127.0.0.1` and defaults to `faster-whisper`, LocalAgreement, and `large-v3`.
4. The [source SBOM](../sbom/README.md) records `NOASSERTION` in its license
   fields. Those entries do not establish license clearance.
5. Before publishing a Docker image, generate an image SBOM, scan the image
   for vulnerabilities, inventory transitive dependency licenses, and verify
   the provenance of the model weights.

Keeping each finding on record with its rationale, scope, and reassessment
criteria supports the practices in Russian national standard 56939-2024,
NIST SSDF PW.4 and PS.3, and the OWASP Software Component Verification Standard.

## Limitations

- Audit optional speech recognition and speaker diarization backends separately
  before enabling them.
- `pip-audit` checks known advisories. It cannot rule out unknown vulnerabilities.
- The source SBOM excludes CUDA and base image layers and the model weights
  downloaded at runtime.
- Building a third-party `sdist` on macOS with an affected version of
  `setuptools` falls outside the VEX decision above.
