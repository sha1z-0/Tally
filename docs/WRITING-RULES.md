# The writing rules, and the evidence behind them

The writer drafts every cover letter by editing the owner's own voice-bank passages. A style check (`server/writer/lint.ts`) and a phrase detector (`server/writer/humanizer.ts`) then test the draft. This page explains why each rule exists. The owner can see and change every rule in the app under Profile, Voice, "Writing rules"; their changes are stored in `server/writer/rulebook.ts`.

**What the rules are for.** The aim is a letter that sounds like the person who sends it and says only true things. The aim is not to "beat" AI detectors, and no rule promises that. Detectors are unreliable and biased (sources 8 and 7c below). The app never ticks a form box saying no AI was used; in the by-hand lane, the owner answers that question.

The sources were checked on 22 November 2026: each was opened and read, and the summaries below are in our own words. Where a rule rests on guidance or judgement rather than research, it says so.

## The rules

### Words and phrases never used

| Rule | Evidence |
|---|---|
| No "AI vocabulary": words that became far more common after chat models appeared (for example *delve*, *underscore*, *showcase*, *intricate*, *pivotal*, *tapestry*). | Measured across millions of papers and abstracts [1, 2, 4], and in a controlled comparison of model and human text, where some of these words ran at over a hundred times the human rate [3]. People use these words too, so the rule counts them as tells to rewrite, not as proof. |
| No inflated significance ("a testament to", "plays a pivotal role", "marks a turning point"), promotional wording, vague attributions ("experts say") or flattery. | Wikipedia's editors list these among the most common signs in submitted text [6]. Careers advice says the same about cover letters: no clichés, no flowery language [10, 11]. |
| No "passionate", and no stock hedges ("I believe", "perhaps") piling up. | Careers guidance against generic, interchangeable wording [10, 11]. A style choice more than a research finding. |
| **The owner's own banned phrases**, and phrases they removed from two or more letters (suggested, never banned without their say). | The owner's own edits are the best evidence of what does not sound like them. |

### Structures to avoid

| Rule | Evidence |
|---|---|
| No "not just X, but Y" contrasts. | Listed by Wikipedia's editors as a frequent sign [6]. |
| No reflexive lists of three ("fast, reliable and scalable"). | Listed by Wikipedia's editors [6]. |
| Plain "is" and "are" instead of "serves as" and "stands as". | Wikipedia's editors note that model text avoids the plain verb [6]. |
| No sentence-opening transitions stacked up ("Additionally", "Moreover", "Notably"). | Wikipedia's editors [6]; repeated sentence templates are measurably more common in model text [9]. |
| Few dashes (one by default; the owner can raise it). | **Weak evidence.** Wikipedia's editors now list heavy em-dash use only as a historical sign [6], and we found no research to cite for it. It is kept as a house style because the owner can loosen or switch it off. |
| No markdown, headings or unfilled placeholders. | A letter is plain prose; a stray "[Company Name]" is a broken letter. The placeholder rule cannot be switched off. |

### How sentences should vary

| Rule | Evidence |
|---|---|
| Sentence lengths vary at least as much as in the owner's own writing (0.8 of their spread by default). | Human news text has more scattered sentence lengths than text from six models [5]. Humans also spread information unevenly through a text, and that unevenness separates human from model text well [7b]. The gap narrows as models grow [7c], so the rule measures against the owner's own writing rather than a fixed ideal. ("Burstiness" in detector marketing [7a] means variation in perplexity, not sentence length; we use the term only for the sentence-length measure.) |
| Vocabulary as varied as the owner's, within 15% by default. | Human text has richer vocabulary than model text in some genres [5]. Measured against the owner, not a target, because the right level depends on the writer. |
| Verbs over "-tion" and "-ment" nouns ("we decided", not "the decision was made"). | Instruction-tuned models use nominalisations about 1.5 to 2 times as often as people [3]. |
| Contractions about as often as the owner uses them. | Matching the owner's own habit keeps the letter in their register. Judgement, not a cited finding. |
| At least two of the owner's own voice-bank passages measurably reused. | The writer edits the owner's words rather than generating new ones; the check proves it did. Employers notice text that reads detached from the applicant's real experience [11]. |

### What an opening and a closing may do

| Rule | Evidence |
|---|---|
| The first sentence names the company, the role or something specific about them. | Careers guidance: say who you are, why you are writing and what for, specific to this employer [10]. |
| No stock openers ("I am writing to express my interest", "I am excited to apply"). | **Guidance, not research.** Careers services warn against generic, mass-produced openings [10, 11]. We found no study that singles out these exact phrases, and some university sample letters still use "I am writing to apply for". The rule stays because the first line is the one most read; the owner can switch it off. |
| The last paragraph asks for something concrete instead of restating the letter. | Wikipedia's editors list formulaic summary conclusions as a sign [6]; careers guidance says to close by asking for the next step [10]. |

### Not a rule yet

- **Participle tails** ("…, showcasing my ability to…"). Instruction-tuned models use present-participle clauses two to five times as often as people [3]. A detector for it would change the humanizer's prompt, so it is left for a later release, with recorded replies refreshed at the same time.

### The rule that never changes

Every claim in a letter is checked against the owner's own facts (the truth lock). It is not a style rule and cannot be switched off. Careers guidance is blunt that applicants must be able to defend every sentence at interview [11].

## Sources

1. Kobak, D., González-Márquez, R., Horvát, E.-Á., Lause, J. (2025). Delving into LLM-assisted writing in biomedical publications through excess vocabulary. *Science Advances* 11(27). doi:10.1126/sciadv.adt3813. Preprint: https://arxiv.org/abs/2406.07016
2. Liang, W., Zhang, Y., Wu, Z., et al. (2024). Mapping the Increasing Use of LLMs in Scientific Papers. arXiv:2404.01268. https://arxiv.org/abs/2404.01268
3. Reinhart, A., Markey, B., Laudenbach, M., Pantusen, K., Yurko, R., Weinberg, G., Brown, D. W. (2025). Do LLMs write like humans? Variation in grammatical and rhetorical styles. *PNAS* 122, e2422455122. doi:10.1073/pnas.2422455122. https://arxiv.org/abs/2410.16107
4. Juzek, T. S., Ward, Z. B. (2025). Why Does ChatGPT "Delve" So Much? Exploring the Sources of Lexical Overrepresentation in Large Language Models. *Proceedings of COLING 2025*, 6397–6411. https://aclanthology.org/2025.coling-main.426/
5. Muñoz-Ortiz, A., Gómez-Rodríguez, C., Vilares, D. (2024). Contrasting Linguistic Patterns in Human and LLM-Generated News Text. *Artificial Intelligence Review* 57, 265. doi:10.1007/s10462-024-10903-2. https://arxiv.org/abs/2308.09067
6. Wikipedia: Signs of AI writing (WikiProject AI Cleanup advice page). https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing. The humanizer's rule taxonomy follows this page; every rule description is our own paraphrase (the page's text is CC BY-SA 4.0 and none of it is copied).
7. a. Tian, E. (2023). Perplexity, burstiness, and statistical AI detection. GPTZero. https://gptzero.me/news/perplexity-and-burstiness-what-is-it/
   b. Venkatraman, S., Uchendu, A., Lee, D. (2024). GPT-who: An Information Density-based Machine-Generated Text Detector. *Findings of NAACL 2024*, 103–115. doi:10.18653/v1/2024.findings-naacl.8. https://aclanthology.org/2024.findings-naacl.8/
   c. Chakraborty, M., et al. (2023). Counter Turing Test (CT²): AI-Generated Text Detection is Not as Easy as You May Think. *Proceedings of EMNLP 2023*, 2206–2239. doi:10.18653/v1/2023.emnlp-main.136. https://aclanthology.org/2023.emnlp-main.136/
8. Liang, W., Yuksekgonul, M., Mao, Y., Wu, E., Zou, J. (2023). GPT detectors are biased against non-native English writers. *Patterns*, 100779. doi:10.1016/j.patter.2023.100779. https://arxiv.org/abs/2304.02819
9. Shaib, C., Elazar, Y., Li, J. J., Wallace, B. C. (2024). Detection and Measurement of Syntactic Templates in Generated Text. *Proceedings of EMNLP 2024*, 6416–6431. doi:10.18653/v1/2024.emnlp-main.368. https://aclanthology.org/2024.emnlp-main.368/
10. James Madison University Career Center. Cover Letters & Letters of Inquiry. https://www.jmu.edu/career/students/career-prep/cover-letters.shtml
11. University of Liverpool Careers and Employability. Using AI in Job Applications and Recruitment Processes. https://www.liverpool.ac.uk/careers/students/using-ai-in-job-applications-and-recruitment/

Claude Code skills that remove AI habits from writing cannot run inside the app. Where their advice matches the sources above, it is already covered by these rules; nothing was copied from them.
