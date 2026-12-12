# Contributing to PulseOps

Thank you for contributing! Please follow these engineering standards so all three tiers remain aligned, secure, and testable.

## Development Workflow

1. Create a feature branch from `main` (`feat/...` or `fix/...`).
2. Keep changes scoped cleanly to the appropriate tier (`frontend/`, `backend/`, `database/`, or `.github/`).
3. Run checks before opening a PR:
   ```bash
   cd backend
   npm install
   npm run lint
   npm test
   ```
4. Validate Docker Compose configuration:
   ```bash
   docker compose -f compose.yaml config --quiet
   ```

## Rules & Conventions

- Never commit `.env` files, credentials, or tokens.
- Keep all SQL queries parameterized (`$1`, `$2`, ...).
- Maintain non-root container definitions, healthchecks, and isolated network boundaries.
- Update `README.md` whenever API endpoints or environment variables change.
