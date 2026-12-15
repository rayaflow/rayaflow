# Security policy

## Supported versions

Only the latest release on the `main` branch is supported. Older commits, forks and modified deployments are not maintained by this project.

| Version | Supported |
| --- | --- |
| Latest `main` | Yes |
| Anything older, or a fork you changed | No |

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately through GitHub's "Report a vulnerability" button on the Security tab of this repository, or by contacting the maintainer directly.

Include the affected endpoint or file, what an attacker could do, and the steps to reproduce it. You will get an acknowledgement when the report is read. Please give a reasonable window to ship a fix before publishing details.

## Scope

In scope: the Worker, the admin API and its authentication, the evaluation endpoint, and the SDK.

Out of scope: your own deployment's configuration, secrets you set yourself, and anything caused by editing the code after you deploy it.

## What this project does not promise

No uptime guarantee, no free support, no security review of your deployment. If you self-host it, securing that deployment is yours: keep the admin token secret, keep your Cloudflare account secure, and review changes before deploying them.
