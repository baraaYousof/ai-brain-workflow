---
id: template-specification-draft
kind: template
scope: global
status: active
tags:
  - brain/template
  - brain/planning
---

# {{PROJECT_TITLE}} specification draft

> [!warning] Planning-ready is structural
> Passing the helper check means this proposal is structurally ready for feature planning. It does not prove semantic quality, implementation correctness, or product acceptance.

## Product outcome

{{FIELD:PRODUCT_OUTCOME}}

## Users and value

{{FIELD:USERS_AND_VALUE}}

## Included scope

{{FIELD:INCLUDED_SCOPE}}

## Non-goals

{{FIELD:NON_GOALS}}

## Constraints

{{FIELD:SPEC_CONSTRAINTS}}

## Interfaces and data

{{FIELD:SPEC_INTERFACES_DATA}}

## Features

Use stable IDs such as `FEAT-001`.

```json brain-features
{{FIELD:FEATURES_JSON}}
```

## Acceptance scenarios

Use stable IDs such as `AC-001` and map every scenario to one or more feature IDs.

```json brain-scenarios
{{FIELD:ACCEPTANCE_SCENARIOS_JSON}}
```

## Rollout and rollback

{{FIELD:SPEC_ROLLOUT_ROLLBACK}}

## Verification plan

{{FIELD:SPEC_VERIFICATION_PLAN}}

## Traceability

{{FIELD:TRACEABILITY}}

## Remaining uncertainties

<!-- brain:remaining-uncertainties:start -->
{{FIELD:REMAINING_UNCERTAINTIES}}
<!-- brain:remaining-uncertainties:end -->

Use exactly `None.` when no planning-blocking uncertainty remains.
