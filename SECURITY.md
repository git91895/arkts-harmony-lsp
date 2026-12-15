# Security Policy

## Supported versions

Security fixes are provided for the latest published minor release (currently the 0.3.x line).

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's Security Advisories tab for this repository
(https://github.com/git91895/arkts-harmony-lsp/security/advisories). Do not open a public issue.

Include the affected version, a minimal reproduction, the impact you expect, and any suggested fix.
We will acknowledge the report within 5 business days and coordinate disclosure.

## Scope

The language server reads workspace files and local HarmonyOS SDK files, and may spawn the local
DevEco compiler, Code Linter, and a worker thread. Path traversal, arbitrary file writes, unsafe
temporary files, credential leaks, and denial-of-service issues caused by untrusted workspaces are
in scope.
