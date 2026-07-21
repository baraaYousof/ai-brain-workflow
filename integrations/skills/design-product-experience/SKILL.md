---
name: design-product-experience
description: Establish or apply a project-specific product experience direction covering user flows, visual preferences, design tokens, component behavior, responsive states, accessibility, and anti-generic-UI constraints. Use when shaping an interface, planning a UI feature, resolving design preferences, reviewing visual consistency, or preventing disconnected AI-generated screens.
---

# Design Product Experience

Turn the user's taste and product needs into testable constraints. Do not invent a brand, redesign unrelated surfaces, or treat attractive output as verified usability.

## Locate the design authority

Reuse the current `brain` orientation. If this skill was activated directly, run `brain` once for read-only orientation and return here without asking it to choose another route. Read only the current Intake, Architecture, Specification, relevant decisions, selected feature slice, and affected code-graph neighborhood.

- During shaping, maintain the Experience Profile inside the existing Architecture Draft and translate it into Specification features and acceptance scenarios. Do not create a competing project-state file.
- For a planning-ready proposal, a material preference change reopens the affected architecture/specification review. Do not patch a frozen feature contract around changed intent.
- During feature delivery, inherit the approved direction and add feature-specific states and checks. If the upstream specification must change, use the existing source-refresh and human approval path.
- For a canonical project without a proposal workspace, produce a governed proposal; do not edit canonical memory directly.

## Clarify preferences efficiently

Ask at most three decision-changing questions in one round. Prefer concrete choices, screenshots, existing brand assets, and liked/disliked examples over abstract design jargon. The user owns visual personality and user-facing trade-offs.

Read [references/experience-quality.md](references/experience-quality.md) and capture only relevant sections. Cover the complete interaction, including loading, empty, error, disabled, success, permission, and responsive states. Define observable accessibility and consistency criteria instead of adjectives alone.

## Prevent generic output

Derive a coherent system from the approved direction: typography, color roles, spacing rhythm, density, layout, component behavior, icon treatment, motion, and content voice. Reuse established project patterns before introducing a new one. Avoid decorative gradients, excessive cards, interchangeable dashboard layouts, random rounded containers, placeholder metrics, and animation without information value unless the approved direction specifically calls for them.

For existing interfaces, inspect the current system before proposing changes. Preserve deliberate conventions and identify inconsistencies with evidence. Do not call a subjective preference a defect.

## Verify and hand off

Map every material design rule to a specification acceptance scenario, feature criterion, or quality check. Use `assure-software-quality` for visual-state, keyboard, contrast, responsive, and regression checks. Report unresolved user preferences explicitly and do not allow them to become fabricated defaults.
