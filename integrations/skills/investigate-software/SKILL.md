---
name: investigate-software
description: Investigate software behavior, defects, architecture uncertainty, change impact, or feasibility with repository evidence and optionally an isolated disposable prototype. Use when the user asks why something happens, requests diagnosis or research, needs an impact assessment, or wants to test a risky assumption before production implementation.
---

# Investigate Software

Produce evidence and a decision-ready finding. Do not silently turn diagnosis into a fix.

## Frame the question

State the observable question, the cost of a wrong conclusion, and what evidence would settle it. Retrieve one bounded Brain context packet, establish Code Layer Navigator freshness, and inspect the returned source paths directly.

For a reported defect, reproduce it when doing so is safe, local, bounded, and non-destructive. If reproduction would touch production, secrets, personal data, money, or irreversible state, do not reproduce; use sanitized evidence and label the limitation.

## Investigate discriminately

For a non-trivial diagnosis:

1. Separate observed facts, user reports, inferences, and assumptions.
2. List only plausible hypotheses that can change the next observation.
3. Prefer a cheap test that distinguishes several hypotheses.
4. Change one diagnostic variable at a time.
5. Stop an identical retry after the first repeated failure; gather new evidence or change the approach.
6. Inspect reverse dependencies and tests before recommending a change.

Do not perform a production fix unless the user asks for it. Route a planned feature to `deliver-software-feature`; route a bug, upgrade, or refactor to `maintain-software-project`.

## Isolate prototypes

A prototype is optional and must test one named uncertainty. Obtain any required permission before commands with side effects. Use a disposable Git worktree or a temporary repository outside the main working tree. Do not write prototype artifacts into the Brain vault, production branch, main code graph, package lock, or canonical records. Do not add a dependency merely for a spike without approval.

Record the hypothesis, exact setup, observation, limitations, and teardown result. Never merge, copy, or refresh the main repository graph from prototype code automatically. A useful prototype result changes the architecture/specification proposal or creates bounded feature work; the prototype itself is not production evidence.

## Report

Lead with `supported`, `not supported`, or `inconclusive`. Include direct evidence, eliminated hypotheses, remaining uncertainty, regression surface, and the smallest next action. Verification gaps remain gaps.
