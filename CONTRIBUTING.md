# Contributing to Rayaflow

Thanks for taking a look. Rayaflow is a small project and it is meant to stay small.

## Before you open an issue

- Check the README and the docs first.
- Search existing issues; someone may have hit the same thing.
- For a bug, include what you ran, what you expected, and what happened, plus the flag state (`on`, `off`, `percent`, `list`) involved.

## Pull requests

- Keep changes focused. One fix or one small feature per pull request.
- Run the tests before opening it: `node test.mjs` and `node worker/test-worker.mjs`.
- Match the existing style: plain JavaScript, no build step for the Worker, no new dependencies unless there is no reasonable alternative.
- Explain the why in the description, not just the what.

## What is welcome

Bug fixes, documentation fixes, compatibility fixes, and small improvements that keep the service simple. Large features or a change to the data model should start as an issue so we can agree on the shape before you write code.

## What to expect

This is maintained on a best-effort basis. Pull requests are reviewed and merged at the maintainer's discretion, and there is no promised response time. Contributions are accepted under the MIT license, the same as the rest of the project.
