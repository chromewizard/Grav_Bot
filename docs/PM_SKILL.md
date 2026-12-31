# Planning a task in Grav Bot

Start with the primary bot and type a brief. Open the team plan before sending.
The preview runs locally. It reads your draft, the roster and the configured model
catalog. It makes zero model calls. Review the proposed seats, platforms, efforts
and estimates before applying anything. Applying saves settings for the listed
seats, including for future messages. Sending is a separate action.

## Three dry runs

| Brief | What to look for with the bundled roster |
| --- | --- |
| Fix a typo in this subject line. | One low-effort seat. |
| Design a landscape with one duck. Review the crop on mobile. Hand off the approved result to Relay. | The PM sets criteria, Fleek owns the visual brief, QA Design Elegance checks the crop and Relay gets the approved result. |
| Deploy an authentication API to production. | An engineering specialist, independent QA and a human sign-off reminder. Try a zero budget to see the plan blocked. |

These examples show assignments. To render an image you still need an image-capable tool.
The review and approval instructions guide the PM. A person must verify the actual
deliverable, reviewer independence and approval before taking consequential actions.

## How the planner chooses

- The selected bot leads. In a room, the planner sticks to its members and uses the
  longest full name mentioned, then a unique first name, then the first member.
  Use the full name for seats with a shared prefix such as “QA”. Start in the primary bot's
  conversation to plan across the entire roster.
- English keywords and brief length flag task type, complexity and risk. Give seats
  descriptive titles such as “UX Designer”, “Security QA”, “Reviewer” or “Relay”.
  The primary bot can add one matching specialist. A review request or a sensitive
  task requires a separate configured reviewer. The planner considers an explicit
  handoff request when choosing a Relay.
- Each seat stays on its own platform. The planner looks for supported effort
  levels and model tiers, preferring the current model on a tie. A compatible API
  uses its default effort. Configuration does not prove account access or skill.
- If the initial estimate exceeds the target for a routine or focused job, the
  planner tries cheaper models on the same platforms, keeping the team intact.
  It never drops a required reviewer to meet the target. If the estimate remains
  too high, applying the plan is blocked. A blank amount means no target.
- The PM prompt asks for a clear acceptance test, one owner per deliverable,
  evidence of completion and a stop condition. The planner cannot interpret every
  brief. Check for missed risks, unnecessary reviewers and ambiguous instructions.

## Interpreting cost

The example rates below are assumptions for comparing plans. They do not come
from a provider invoice. Check your own account terms before spending.

| Relative tier | USD per million input tokens | USD per million output tokens |
| --- | ---: | ---: |
| 1 | 0.30 | 1.50 |
| 2 | 1.25 | 5.00 |
| 3 | 5.00 | 20.00 |

The forecast allows one turn per seat. Each turn includes 1,000 input tokens for
context plus an estimate of the seat prompt and two copies of the draft at four
characters per token. Output allowances are 400, 1,000 or 2,000 tokens for a
routine, focused or deep assignment. Costs round up to a millionth of a dollar
per turn. The planner accepts up to six decimal places in USD.

The target governs this proposal only. It cannot cap provider charges. Prior
messages, attachments, hidden reasoning, tools, retries, later handoffs, caching,
local compute and subscription quotas can all change your real cost. A configured
local model can have a positive planning estimate even when its API has no fee.
