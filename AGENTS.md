# Documents

## Specs

Documents describing the current state are in docs/specs. Always update these after executing any plan:

- [PRD](docs/specs/PRD.md)
- [Technical design](docs/specs/DESIGN.md)
- [API reference](docs/specs/API.md)
- [Glossary](GLOSSARY.md)
- [ADRs](docs/adr)

## Plans

Location: docs/plans

Documents describing work in progress. Always mark these as done after executing on parts
of a plan or remove them after fully executing the plan.

## Verification

Before finishing any task that modifies code, tests, build/tooling config, or dependencies, run `npm run verify` and ensure all checks pass.
