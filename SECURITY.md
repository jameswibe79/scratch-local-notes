# Security Policy

## Supported version

Security fixes are applied to the latest commit on the `main` branch.

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting for this repository instead of opening a public issue. Include:

- the affected version or commit;
- clear reproduction steps;
- the expected and observed behavior;
- the security or privacy impact.

Do not include real note content, credentials, access tokens, or other personal data. Use synthetic examples.

You should receive an initial response within seven days. Please allow time to investigate and publish a fix before disclosing the issue publicly.

## Security scope

The application keeps notes in browser `localStorage`; it does not encrypt them. Users are responsible for securing their browser profile, device, exported backup files, and any browser extensions that can access page data.
