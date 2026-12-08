# Why an onboard engine twin matters

Nadi watches the piston engine of a long-endurance drone and says *which* fault is developing and *how long* is left, minutes before a fixed limit would trip. This page sets out the problem with public sources, and what Nadi's own test results do and do not show.

## The engines, and who flies them

- The IAI Heron, a medium-altitude long-endurance drone, is powered by a single Rotax 914 turbocharged four-cylinder piston engine, rated at 115 hp (86 kW) ([Aviation Week](https://aviationweek.com/defense/program-dossier-iai-heron)).
- India operates the Heron in the Air Force and the Navy ([FlightGlobal](https://www.flightglobal.com/india-to-get-enhanced-heron-uavs/112095.article)). In 2021 the Indian Air Force was reported to operate 68 unarmed Heron 1s, and it has since inducted the Heron Mk II, which carries the Rotax 915 iS ([Jerusalem Post via PressReader](https://www.pressreader.com/israel/jerusalem-post/20210930/281646783296542), [Aviation Week](https://aviationweek.com/defense/program-dossier-iai-heron)).
- The MQ-1 Predator, whose accident reports are public, flew on the Rotax 914F, a four-cylinder engine rated at 115 hp ([US Air Force fact sheet](https://www.af.mil/News/Article-Display/Article/104469/mq-1b-predator/)).

Nadi's engine model is built for this class of engine: four cylinders, turbocharged, liquid-cooled heads, with the eight channels such an engine reports (rpm, manifold pressure, EGT, head temperature, oil temperature and pressure, fuel flow, vibration).

## How these engines fail: the accident reports

The US Air Force publishes accident investigation board reports for its drones. The engine-related ones read like Nadi's fault list:

| Date | Aircraft | What the board found | Nadi fault class |
|---|---|---|---|
| 1 May 2011 | MQ-1B, Jalalabad | A failed prop thrust bearing filled the oil with metal particles, which **clogged the oil filter** and starved the turbocharger and engine. The crew saw high turbo oil temperature and abnormal oil and manifold pressure before the aircraft descended and was lost; loss valued at $2.02 million ([report](https://airandspaceforces.com/PDF/AircraftAccidentReports/Documents/2011/050111_MQ-1B_Afghanistan.pdf)) | oil filter clog |
| 21 Feb 2012 | MQ-1B, Djibouti | A **turbocharger bearing** failed, oil leaked into the intake, combustion and power dropped, and EGT fell ([report](https://www.airandspaceforces.com/PDF/AircraftAccidentReports/Documents/2012/022112_MQ-1_Djibouti_full.pdf)) | turbo degradation |
| 30 Jan 2012 | MQ-1, Kandahar | A coolant supply line failed and the engine **overheated** ([Air & Space Forces](https://airandspaceforces.com/engineoverheatingdoomedpredator)) | coolant loss |
| 26 Apr 2014 | MQ-1B, Jalalabad | A rapid **oil leak** seized the engine ([report](https://www.airandspaceforces.com/PDF/AircraftAccidentReports/Documents/2014/042614_MQ1B_jalalabad.pdf)) | oil loss (closest: oil filter clog) |
| July, Iraq | MQ-1 | The aircraft received **faulty data from its manifold pressure sensor** ([Air & Space Forces](https://www.airandspaceforces.com/1100predator/)) | sensor fault (Nadi models one: EGT sensor drift) |

In one January 2007 Predator loss, the engine was failing for 15 minutes but the data it sent back stayed within normal parameters, so the crew did not see it until the end; a growing crack in the crankshaft seized the engine ([Nick Turse, TomDispatch, via Common Dreams](https://www.commondreams.org/views/2012/01/16/crash-and-burn-future-robot-warfare)). *Within normal parameters* is exactly what a fixed-limit alarm sees. A model of what the engine *should* be doing at this throttle, altitude and temperature can see a drift long before a limit is crossed.

The scale: a Washington Post investigation counted more than 400 large US military drones lost in crashes since 2001, from mechanical failures, human error and weather ([AVweb summary](https://avweb.com/flight-safety/400-military-drone-crashes-since-2001/)).

## What Nadi adds, in its own tests

All numbers below are from simulation, on missions the classifier never saw in training (README, results/).

- **Earlier warning.** Over 1,000 randomised 30-minute missions, Nadi detected all 875 injected faults and named the right one for each. Where the redline also fired, Nadi was first in 470 of 471 missions, with a median 5.1 minutes of extra warning.
- **Faults a redline never sees.** A worn turbocharger and an induction leak never crossed a fixed limit in any test mission (0 of 125 each); Nadi detected all 250.
- **Few false alarms.** On 500 separate healthy flights, Nadi raised 6 false alerts.
- **The physics twin earns its place.** With the twin replaced by a learned model trained on 300 healthy flights (ridge regression, or a small neural network) and everything else the same, the learned monitors false-alerted on 85-100% of healthy test flights at the same threshold; with a threshold eight times higher the neural network still false-alerted on 26% of them, against 0 for the twin on the same 125 flights (results/baseline/summary.md).
- **It keeps running when the software around it fails.** On QNX 8.0, crashing, hanging or overloading the diagnosis process did not stop the twin's 10 ms cycle (README, chaos campaign).
- **A compromised diagnosis process cannot take the CPU.** When the diagnosis process raises itself to priority 62, the stock image lets it, and the sensor bus stops for 5 seconds. On Nadi's hardened image (QNX security policy, `procnto -P 21s`) it is held at 20, and the longest gap between sensor-bus frames is 11 ms against the normal 10 ms (results/escalation/).

## What this does not show yet

- **No real engine data.** The test engines are a physics model with 3% unit-to-unit variation and two effects the twin does not model. That is a fair test of the method but it favours a physics twin; a real Rotax 914 on a test bench is the next step.
- **No flight hardware.** Nadi runs on QNX 8.0 in an x86_64 virtual machine. The 64-bit ARM build (the Raspberry Pi architecture) compiles but has not run yet: this SDP has no ARM board support for QEMU. Timing numbers from a VM are noisier than real hardware would be.
- **Not certified.** QNX OS for Safety is certified to ISO 26262 ASIL D and IEC 61508 SIL 3 ([QNX](https://qnx.software/content/dam/qnx-xwalk/pdf/industry-briefs/qnx-automotive-solutions-short.pdf)), which is why it is a sensible base for an onboard health unit; Nadi itself has no certification and no DO-178C process behind it.

## Why QNX for the onboard part

QNX software runs in more than 275 million vehicles ([QNX, December 2025](https://finviz.com/news/254993/qnx-embedded-technology-now-powering-more-than-275-million-vehicles-on-the-road)). The properties Nadi relies on are the ones that make that possible: each part of the system is its own protected process, the kernel enforces priorities and CPU budgets, a crashed process is restarted in milliseconds without disturbing the rest, and the kernel can record exactly who ran when, so a timing claim can be checked instead of trusted.
