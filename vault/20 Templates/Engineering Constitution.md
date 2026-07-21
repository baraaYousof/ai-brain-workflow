---
id: template-engineering-constitution
kind: template
scope: global
status: active
tags:
  - brain/template
  - brain/planning
  - brain/engineering
---

# {{PROJECT_TITLE}} engineering constitution

> [!warning] Exact project rules, not generic advice
> This proposal defines the production repository shape that feature tasks and implementation plans must obey. Use concrete paths, commands, boundaries, and stable rule IDs. Do not replace requirements with summaries.

## Technology stack

{{FIELD:TECHNOLOGY_STACK}}

## Repository structure

Declare the production roots and the files a human reviewer opens first. Frontend or backend may be not applicable only with a specific reason.

```json brain-repository-layout
{{FIELD:REPOSITORY_LAYOUT_JSON}}
```

## Module boundaries

{{FIELD:MODULE_BOUNDARIES}}

## Naming rules

{{FIELD:NAMING_RULES}}

## Testing and quality gates

{{FIELD:TESTING_QUALITY_GATES}}

## Error handling and observability

{{FIELD:ERRORS_OBSERVABILITY}}

## Security and configuration

{{FIELD:SECURITY_CONFIGURATION}}

## Reviewer entrypoints and documentation

{{FIELD:REVIEWER_ENTRYPOINTS}}

## Maintenance and evolution

{{FIELD:MAINTENANCE_EVOLUTION}}

## Enforceable rules

Use dense, never-reused IDs such as `CONST-001`. Each feature task cites every applicable rule by ID.

```json brain-constitution-rules
{{FIELD:CONSTITUTION_RULES_JSON}}
```

## Exceptions and open engineering questions

<!-- brain:engineering-uncertainties:start -->
{{FIELD:ENGINEERING_UNCERTAINTIES}}
<!-- brain:engineering-uncertainties:end -->

Use exactly `None.` when no planning-blocking engineering question remains.
