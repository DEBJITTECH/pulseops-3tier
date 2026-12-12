## Summary

Describe the change and which tier(s) it touches (Tier 1 Presentation, Tier 2 Application, Tier 3 Data, or CI/Governance).

## Checklist

- [ ] `npm run lint` and `npm test` pass inside `backend/`
- [ ] `docker compose -f compose.yaml config --quiet` validates cleanly
- [ ] No secrets or `.env` files committed
- [ ] Security headers, input validation, and parameterized SQL preserved
