# Gate and load tests

The gate runs these steps on a branch, in this order, and stops at the first red one:

| Step | What it proves |
|---|---|
| `prepare` | The dependencies install from the lock file. |
| `types`, `lint`, `build` | `tsc --noEmit`, ESLint and `npm run build`, at the same time. |
| `unit` | `npm test`, with `/tmp` in memory: the tests do not depend on how busy the disk is. |
| `integration` | `npm run test:integration` over that build, in four parts. Each part has its own Postgres and Redis, and none has internet. |
| `image` | The production image starts from an empty database, with PostgreSQL and with MySQL, also without its `.env`, and can create a bot. |
| `secrets` | gitleaks over the commits the branch adds, or, for the base branch itself, over the ones after `GATE_ROOT` (`origin/main`, if it says nothing). |
| `dependencies` | `npm audit` of what production installs: no high or critical advisory. |
| `load` | The scenarios below, within the limits of the machine, in `test/load/limits`. |
| `soak` | The same image for an hour, within its limits. Only when it is asked for. |

`Jenkinsfile` runs it and keeps a one-page `report.md` with the verdict, the measures and the end of the log that failed.
The job has to define these parameters:

| Parameter | Meaning |
|---|---|
| `BRANCH`, `COMMIT` | What to test. The commit must be in the repository that the agent sees as `/repo`. |
| `BENCH` | Where to take `test/load` from when the branch does not have it. |
| `GATE_BASE` | Branch already audited, from which the others start, such as `origin/develop`. Without it, `origin/main`. |
| `PROFILE` | `short` (rounds of 15 seconds), `long` (rounds of 60) or `none`. |
| `SOAK_MINUTES` | Minutes of the soak, 0 to skip it. It needs a load, `short` or `long`. |

The agent needs the label `docker`, Node 20 or later, and Docker with Compose and buildx.

## Run it by hand

It needs Bash, Git, and Docker with Compose and buildx. The report also needs Node, and the locks of a shared machine, `flock`.
Each step is one command. `RUN_ID` keeps the containers and images of two runs apart: give each one its own `REPORT_DIR` too. Only
one load can run at a time, because its network has fixed addresses.

```bash
export RUN_ID=mine LOAD_SITE=server
test/load/gate.sh prepare          # every other step needs it
test/load/gate.sh unit
test/load/gate.sh build            # `integration` runs this build
test/load/gate.sh integration
test/load/gate.sh image            # `load` runs this image
test/load/gate.sh load short       # or: load long
test/load/gate.sh soak 60          # on the image that `load` made
LOAD_ARGS='--only reads --rounds 1' test/load/gate.sh load
test/load/gate.sh clean
node test/load/report.mjs test/load/report   # the same page as in Jenkins
```

On a machine shared with other heavy jobs, `GATE_LOCK` is a file that each step locks while it runs, with `flock`: the others
can go in between two steps. After an hour of waiting, the step is red and says that nothing was tested. `load` and `soak` lock
it alone, and then `MEASURE_LOCK`, if there is one.

`LOAD_SITE` is the machine that measures, one of the files of `test/load/limits`. It has no default: the figures of one
machine say nothing about another.

With Docker in a virtual machine, as on macOS, it needs 6 processors, 12 GB of memory and 30 GB of disk, and the
repository must be in a folder that the virtual machine sees. The report cannot tell whether the computer around it is
busy: look at that yourself before believing a red.

The logs and the measures stay in `test/load/report/`, which Git ignores. When a send fails, `raw/<scenario>.<round>.failed-sends.json`
has what it got: the status, the error of k6, the milliseconds and the start of the body. The status 0 is no answer at
all, such as after the 30 seconds that k6 waits. The log of the load has them counted.

## The bench

`test/load/compose.yaml` starts the production image of the branch, with the settings of `.env.example`, over the simulated
WhatsApp of `test/support/simulated-whatsapp.mjs`: Baileys builds and reads every stanza, and only its WebSocket is replaced. The
simulated calls are added on branches that have them. Postgres, Redis, the webhooks and k6 share an internal network, so
nothing can reach WhatsApp or the internet.

The load refuses to start anywhere else. `test/load/lib/target.mjs` only accepts `127.0.0.1`, `localhost` and the names of
the bench, and the server must also say that it is the bench (`GET /bench`), so an API that happens to listen on this
machine is refused too.

## Scenarios

| Scenario | Load |
|---|---|
| `send-1`, `send-10`, `send-50` | Texts from 1, 10 and 50 instances, at 10, 15 and 20 per second. |
| `reads` | Chats and messages with 200,000 messages in the database. |
| `isolation` | Two customers reading, sending and trying the instance of the other one. |
| `calls` | Simultaneous calls up to the limit, and one more. Only with simulated calls. |
| `limits` | Wrong keys, bodies of 48 MB with a wrong key and of 140 MB with a right one, while another customer keeps sending. |
| `webhooks` | Healthy webhooks next to slow ones and to others that never answer. |
| `soak` | Sends and reads at a steady pace, watching memory, connections and descriptors. |

The pace is fixed: when the API slows down, the requests keep coming. Each scenario runs three times, in whole rounds.
Of a time, what counts is the second best round: one bad moment of the machine spoils one of them, and a slower server
is slower in the others too. Of everything else (failures, lost events, data of another customer), the worst one. A
round with the machine busy with something else is repeated, twice at most, and its times do not count when there are
two quiet ones; its failures do. The report says how busy the machine was.

The longest pause of the server has two rules, because a pause depends on when the garbage collector passes:

- The second best round has the limit of the machine, twice the worst of three runs. It sees a server that always stops.
- None of the rounds that count can go beyond 1,000 ms, `worstLimit`. It sees a server that stops once, for too long. The
  figure does not come from these runs: it is what we already asked of the server when somebody attacks it, that nobody
  waits more than a second because of another customer. In five good runs, the worst pause was 226 ms.

On the machine of `server.json`, one process sends between 30 and 40 texts per second. The pace of the scenarios is below
that, because beyond it what is measured is the queue. Besides the p95, the report gives the median and the processor time
of each send: they move less with the machine, and show a small slowdown that the p95 hides.

More scenarios can live outside the repository: `EXTRA_SCENARIOS` is a folder with `.mjs` files that export by default
`{ name, limits, known, run(tools) }`. `test/load/run.mjs` explains what they receive. They only add checks of their own:
the load does not start if one brings a limit or a known failure for a check of the repository. The report lists what they
bring.

## Limits

`test/load/limits/common.json` has what is the same everywhere, such as no failed send or no answer with data of another
customer. `server.json` has what depends on the machine that measures: times, memory and processor. Any other machine needs a
file of its own, and none can change a common limit.

Each check has its `limit`, its `unit` (`ms` for a time; without a unit the load does not run) and `why`, where the
margin comes from. The ones of a site also have `baseline`, what the reference branch measured in three separate runs,
or in fewer when `why` says so. `min: true` means that lower is worse, `worst: true` that a time takes its worst round,
`worstLimit` that no round can go beyond it, and `timing: true` that, like the times, it only counts from the quiet
rounds. `machine` is how busy the machine was then.

- A check without a measure is red. A scenario that stops measuring must not look healthy.
- A measure without a limit is red too, and the load does not start with a site that has none.
- The soak still has no limits for memory, descriptors and connections, so it is red. An event for a webhook that never
  answers is tried for 30 minutes, and until then its queue grows: a shorter soak cannot tell a queue from a leak.
- A limit is not raised to turn a branch green. If a slowdown is wanted, measure the branch three times and change
  `baseline`, `limit` and `why` in a commit of its own.
- To add a machine, copy the file of another one, run the load three times on the reference branch and write its figures.

## Known failures

`known-failures.json` lists the failures that already have an owner: tests, checks of the image, advisories and limits,
each one with its identifier. They do not turn the gate red, but the report counts them in its first line and shows
them with the identifier. When one stops failing, the report says that it can be taken out of the list.

A made-up or public value that gitleaks takes for a key goes in `secrets`, with its exact fingerprint and why it is not a
secret. It is the only way: the comment `gitleaks:allow` does not count. What a merge brings by itself is checked too.

They only cover the failure that was written down. A known test and a known check of the image need their message, which
cannot be empty, and a known limit has a second one, `limit`, that it cannot go beyond: with another reason, or worse,
the gate turns red. When a branch changes anything of the gate, the report says so at the top.
