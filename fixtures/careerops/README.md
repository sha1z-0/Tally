# A stand-in career-ops folder

Used by `scripts/checks/c1-careerops.ts` to test the career-ops integration without installing career-ops. The files
follow the shapes career-ops 1.40.0 documents (inbox, `portals.yml`, reports). Every company, link and sentence here is
made up for the tests; nothing is copied from career-ops.

`scripts/checks/c2-careerops-apply.ts` also uses report 003, whose `## Application Answers` section has the shape
career-ops's `application-answers.mjs` writes, `data/applications.md` (its tracker), and `apply-run-output.txt`, the
kind of output an unattended apply-mode run prints (`modes/apply.md`).
