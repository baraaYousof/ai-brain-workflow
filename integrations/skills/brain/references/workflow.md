# User workflow

The user normally remembers one action: open the software repository and activate **Brain** from the agent's skill picker. Claude Code may expose the installed skill as `/brain`; other hosts may display a skill chip or explicit skill name.

No Brain activation means ordinary chat. Brain activation means project-aware work.

```text
Open Brain
  -> recognize this repository
  -> show current project work
  -> let the user choose any useful action
       idea | adopt | investigate | design | decide
       feature | validate | release | maintain
  -> retrieve only the context for that action
  -> verify and record the outcome honestly
  -> return to the project view
```

The project is not one linear pipeline. Several features may be in different states, and validation may send work back to design, investigation, or delivery. One individual change still has a safe local order: understand the goal, inspect current evidence, plan when needed, perform authorized work, verify it, and record what actually happened.

The Brain never treats a previous chat as project state. A fresh agent reconstructs state from the repository identity, governed project records, feature records, decisions, and the fresh code graph.
