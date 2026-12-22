# Pocket Ecosystem

Day 22 of [Advent of AI Slop](https://advent-of-slop.quesma.com/day/22/): a patch of mossy forest
floor on which slime moulds forage, fuse, fight, fruit and evolve.

- Eight kinds, each with its own way of moving, body and habits: Yellow net, Amber fan, Red lace, Pink cushion, Purple
  thread, Blue coil, Cream coral and Olive fold. News names the kinds it is about, on the ground where it happens.
- **Move** over the ground to warm it: slime comes to it, and generations there pass faster and mutate more.
- **Click** to sow spores of the rarest kind. The page tells when your colony has made its way.
- **Press and hold** (or hold space) to grow a bubble in which time runs eight times faster, while outside it nearly
  stands still. Let go to read what happened inside.
- **Drag** to look around; scroll or pinch to come closer.

## How it works

Up to 262,144 agents live on the GPU, each with eight genes: how it senses, turns, moves, eats, fights and divides,
and a recognition tag, which is its colour. There is no fitness function. Agents that eat enough divide, with
mutations; the rest starve, get killed, or gather into fruiting bodies whose spores start again elsewhere.

- `src/sim.ts`: agents, trails, bacteria, contraction waves (WebGL 2, through three.js)
- `src/life.ts`: fruiting, spores and mating, splitting, runners, the news, the build of each genus, the parasite of the commonest strain
- `src/terrain.ts`, `src/world.ts`, `src/post.ts`: the ground, plants and light, the slime as a translucent gel, and the lens
- `src/ui.ts`, `src/sound.ts`: the names on the ground, the list of kinds, the river of their history, the sound

Day turns to night and back, it rains now and then.

`?age=9000` opens an older patch, and `?view=turn,tilt,distance,x,z` places the camera.

## Sources

No external pictures, sounds or data: all is generated. The biology it leans on:

- Jones, [particle model of *Physarum* transport networks](https://uwe-repository.worktribe.com/output/985963/influences-on-the-formation-and-evolution-of-physarum-polycephalum-inspired-emergent-transport-networks)
- Tero et al. 2010, [Rules for biologically inspired adaptive network design](https://pubmed.ncbi.nlm.nih.gov/20093467/)
- Alim et al. 2013, [Random network peristalsis in *Physarum*](https://pmc.ncbi.nlm.nih.gov/articles/PMC3746869)
- Reid et al. 2012, [Slime mold uses an externalized spatial "memory"](https://pmc.ncbi.nlm.nih.gov/articles/PMC3491460)
- [Segregation of factors controlling fusion between plasmodia](https://cambridge.org/core/services/aop-cambridge-core/content/view/71A96207B25F1F210838ECB237E536E2/S0016672300011630a.pdf/segregation-of-factors-controlling-fusion-between-plasmodia-of-the-true-slime-mould-physarum-polycephalum.pdf)
- [Starvation and light in sporulation](https://pmc.ncbi.nlm.nih.gov/articles/PMC94813/)

What is invented is listed in the page, under "Field notes".

## How it was made

Claude Opus 5.6 in Claude Code, from one prompt, one round of critique, a request to go
on for two hours, one to make it more organic, slower and free of animals, and one for distinct kinds and the bubble. Parameters were chosen by running variants side by side and comparing population, diversity and
pictures.

Tokens, from `/usage` after the first version (everything after it, the redraw and two more hours of work, is not counted):

- Claude Opus 5.6: 101.3k output, 595 input, 3.7M cache read, 166.5k cache write
- Claude Haiku 5.5, for 7 web searches: 7.1k output, 100.7k input
- Estimated cost: $4.19
