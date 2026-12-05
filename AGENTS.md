## Agent skills

### Issue tracker

# Documents

## Specs

Documents describing the current state are in docs/specs. Always update these after executing any plan:

- [PRD](docs/specs/PRD.md)
- [Technical design](docs/specs/DESIGN.md)
- [Glossary](GLOSSARY.md)
- [ADRs](docs/adr)

## Plans

Documents describing work in progress. Always mark these as done after executing on parts
of a plan or remove them after fully executing the plan:

- [mvp-implementation.md](docs/plans/mvp-implementation.md)

## Verification

Before finishing any task that modifies code, tests, build/tooling config, or dependencies, run `npm run verify` and ensure all checks pass.
