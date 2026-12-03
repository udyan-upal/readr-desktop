# Security policy

readr desktop runs entirely on your machine. PDFs, reading positions and notes stay in
`~/.readr-desktop/`; the only outbound network call is text-to-speech synthesis.

## Supported versions

| Version                       | Supported        |
| ----------------------------- | ---------------- |
| `main` and the latest release | ✅               |
| Older releases                | Best effort only |

Security fixes land on `main` and in the next release. If you run an older build, upgrading is the
first step.

## Reporting a vulnerability

**Do not open a public issue for a security problem.**

Report it privately through GitHub's
[private vulnerability reporting](https://github.com/udyan-upal/readr-desktop/security/advisories/new)
form. If the form is unavailable, contact [@udyan-upal](https://github.com/udyan-upal) on GitHub and
ask for a private channel.

Please include:

- a description of the issue and its impact;
- the readr version or commit, and your macOS version;
- reproduction steps or a proof of concept;
- any suggested fix or mitigation.

Never include real personal PDFs, notes or other private data in a report. Use a minimal synthetic
document instead.

## What to expect

- We aim to acknowledge a report within 7 days.
- We will investigate, keep you informed of progress, and credit you in the fix and release notes
  unless you prefer to stay anonymous.
- Please give us a reasonable opportunity to ship a fix before public disclosure.

This is a volunteer project, so these are best-effort targets rather than guarantees.

## Scope

In scope:

- path traversal or escaping `library/` through `/api/pdf`, uploads or notes;
- escaping the renderer sandbox or the `readr://app` origin;
- bypassing the CSP or navigation restrictions;
- arbitrary file read/write, command execution or data exfiltration;
- unsafe handling of PDFs or TTS responses.

Out of scope:

- Gatekeeper warnings caused by the intentionally unsigned builds;
- vulnerabilities in Microsoft's Edge TTS service or in Electron/pdf.js themselves (report those
  upstream, though we are happy to hear about impact here);
- attacks that require an already-compromised local account or physical access to the machine;
- denial of service by opening a huge or malformed local PDF that only affects the person opening
  it.
