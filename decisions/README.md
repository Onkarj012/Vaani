# Decisions

One file per decision, so two PRs can each add one without a conflict. The folder listing is the index: names start with the date, so it sorts by age.

- Everything still in force: `grep -l "^- status: active" decisions/*.md`
- Every decision in one line: `grep -h "^# " decisions/2*.md`

## Add a decision

Create `decisions/YYYY-MM-DD-short-name.md`, with the date in IST:

```markdown
# The decision in one line

- rejected: ...
- why: ... (or "not stated")
- source: T3 thread "<title>"
- status: active
```

To reverse one, add a new file and change the old one's status to `superseded by <file name>`. Do not delete the old file.
