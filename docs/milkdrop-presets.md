# Milkdrop presets: licence evidence

STATUS decision #15, answered on 2026-12-19: _keep the presets that have clear licenses and credit them accordingly._ This file records what was checked for each preset in `butterchurn-presets` 2.4.7's main pack, the 100 presets Nusic shipped until then (ADR-479). The rule and the outcome are ADR-556.

## The rule

A preset's terms are **clear** when either:

- its author or rights holder gave it an explicit licence or public-domain dedication; or
- it is part of a release whose licence plainly covers the preset files.

These **don't count**: a preset being free to download; a forum post; a pack's curator or packager claiming a licence for other people's work without evidence that the authors agreed. When in doubt, the preset is left out.

## Outcome

**No preset qualifies, so none ship.** Milkdrop isn't offered as a visualizer until one does. `butterchurn-presets`' MIT licence ("Copyright (c) 2013-2018 Jordan Berg") is its packager's: it covers the packaging and conversion, not the presets, which are the work of the authors named in their titles.

## Sources checked

Checked on 2026-12-19.

<a id="s1"></a>**S1. The pack itself.** `butterchurn-presets` 2.4.7 ([npm](https://www.npmjs.com/package/butterchurn-presets)) ships one `LICENSE`, the MIT licence with "Copyright (c) 2013-2018 Jordan Berg", and a README that says only "Presets for the Butterchurn Music Visualizer". The converted presets carry no licence text, and nothing in the package says their authors agreed to a licence.

<a id="s2"></a>**S2. MilkDrop 2's open-source release (2.25c, 2013).** [SourceForge](https://sourceforge.net/p/milkdrop2/code/ci/master/tree/src/), linked from [geisswerks.com/milkdrop](https://geisswerks.com/milkdrop/). The tree holds only source code (`Agave`, `Wasabi`, `Winamp`, `ns-eel2`, `nu`, `vis_milk2`): no presets and no licence file. projectM's read-only mirror ([projectM-visualizer/milkdrop2](https://github.com/projectM-visualizer/milkdrop2)) has 96 files and folders, all under `src/`, none of them a preset. The licence is in each source file's header ([plugin.cpp](https://sourceforge.net/p/milkdrop2/code/ci/master/tree/src/vis_milk2/plugin.cpp)):

> Copyright 2005-2013 Nullsoft, Inc. All rights reserved. Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met: …

The release's installer script, [milkdrop.nsi](https://sourceforge.net/p/milkdrop2/code/ci/master/tree/src/vis_milk2/milkdrop.nsi), copies the presets from the packager's own Winamp install (`File "C:\program files\winamp\plugins\milkdrop2\presets\*.milk"`). They were never part of the release, so its BSD licence doesn't reach them.

<a id="s3"></a>**S3. MilkDrop 1.04b's source (2003).** [milkdrop_104b_src.zip](https://geisswerks.com/milkdrop/milkdrop_104b_src.zip) does include a `presets.zip` of 436 presets. Two of the 100 are among them: _Rovastar - Oozing Resistance_ and _Unchained - Unified Drag 2_. Its licence, in `DOCUMENTATION.TXT` and each source header, is Nullsoft's, and names the source code only:

> Copyright (C) 1999-2002 Nullsoft, Inc. This source code is provided 'as-is', without any express or implied warranty. … Permission is granted to anyone to use this source code for any purpose, including commercial applications, and to alter it and redistribute it freely, subject to the following restrictions: …

Its `milkdrop.html` (§8) credits the presets to their own authors: "a super special thanks go out to the following preset authors for their excellent artistic & mathematical work: … Rovastar … Unchained". The licence doesn't plainly cover those authors' presets, so they don't qualify. (MilkDrop 1.04's source zip, `milkdrop_104_src.zip`, has a password-protected `presets.zip`.)

<a id="s4"></a>**S4. projectM's preset repositories.** [presets-cream-of-the-crop](https://github.com/projectM-visualizer/presets-cream-of-the-crop/blob/master/LICENSE.md) and [presets-en-d](https://github.com/projectM-visualizer/presets-en-d/blob/master/LICENSE.md) say, in their `LICENSE.md`:

> Milkdrop presets were, in almost all cases, not released under any specific license. Theoretically, each preset author holds the full copyright on any released presets. Since the presets were freely released and have been used in so many packages and applications in the past two decades, it is safe to assume them to be in the public domain.

That is a curator's assumption, not the authors' dedication, so it doesn't count. [presets-milkdrop-original](https://github.com/projectM-visualizer/presets-milkdrop-original) ("all original presets published with the latest official Milkdrop release") and [presets-projectm-classic](https://github.com/projectM-visualizer/presets-projectm-classic) have no licence file. A search of every file in these four repositories (about 14,600) found no licence, copyright or public-domain line in any preset.

<a id="s5"></a>**S5. Debian's projectM package.** Its [copyright file](https://sources.debian.org/data/main/p/projectm/3.1.12-4/debian/copyright) puts every file, presets included, under "Files: \* / Copyright: 2003-2020 projectM Team / License: LGPL-2.1+". That is a packager's blanket line, and projectM itself says the presets have no licence (S4).

<a id="s6"></a>**S6. Ryan Geiss's pages.** [geisswerks.com/milkdrop](https://geisswerks.com/milkdrop/), [About MilkDrop](https://geisswerks.com/about_milkdrop.html) and the [preset authoring guide](https://www.geisswerks.com/milkdrop/milkdrop_preset_authoring.html) give no licence or redistribution terms for presets, his own or anyone's; the only rights line is "MilkDrop was written by Ryan Geiss and is copyright (c) 2001-2012 Nullsoft, Inc." His favourite-presets zip comes with no terms.

<a id="s7"></a>**S7. Winamp's 2024 source release.** It was published under the Winamp Collaborative License, which forbids distributing modified versions, and the repository was withdrawn in October 2024 ([Hackster](https://www.hackster.io/news/llama-group-releases-the-winamp-source-code-but-beware-its-restrictive-license-189e1b933c42), [Tom's Hardware](https://tomshardware.com/tech-industry/winamp-owner-deletes-open-source-repository-after-a-bumpy-month-on-github)). Whatever presets it held, it grants no licence Nusic could use.

<a id="s8"></a>**S8. The authors.** Web searches for a licence from the authors credited below (Flexi, martin, Geiss, suksma, Rovastar, Zylot and others) found none. Collections such as [mdpresetpack](https://sourceforge.net/projects/mdpresetpack/) and [all-milkdrop-presets](https://sourceforge.net/projects/all-milkdrop-presets) state no licence either.

## The presets

In the pack's order (the old `visualizer.milkdropPreset` number). _Credited_ is the part of the name before the first " - ", the Milkdrop convention for the author; remixes often credit more people later in the name. No row has a licence, so no row has a source quoting one.

| #   | Preset | Credited | Licence | Ships |
| --- | ------ | -------- | ------- | ----- |
| 1 | \$\$\$ Royal - Mashup (197) | \$\$\$ Royal | None found | No |
| 2 | \$\$\$ Royal - Mashup (220) | \$\$\$ Royal | None found | No |
| 3 | \$\$\$ Royal - Mashup (431) | \$\$\$ Royal | None found | No |
| 4 | \_Aderrasi - Wanderer in Curved Space - mash0000 - faclempt kibitzing meshuggana schmaltz (Geiss color mix) | Aderrasi | None found | No |
| 5 | \_Geiss - Artifact 01 | Geiss | None found | No |
| 6 | \_Geiss - Desert Rose 2 | Geiss | None found | No |
| 7 | \_Geiss - untitled | Geiss | None found | No |
| 8 | \_Mig\_049 | Mig | None found | No |
| 9 | \_Mig\_085 | Mig | None found | No |
| 10 | \_Rovastar + Geiss - Hurricane Nightmare (Posterize Mix) | Rovastar + Geiss | None found | No |
| 11 | Aderrasi + Geiss - Airhandler (Kali Mix) - Canvas Mix | Aderrasi + Geiss | None found | No |
| 12 | Aderrasi - Potion of Spirits | Aderrasi | None found | No |
| 13 | Aderrasi - Songflower (Moss Posy) | Aderrasi | None found | No |
| 14 | Aderrasi - Storm of the Eye (Thunder) - mash0000 - quasi pseudo meta concentrics | Aderrasi | None found | No |
| 15 | An AdamFX n Martin Infusion 2 flexi - Why The Sky Looks Diffrent Today - AdamFx n Martin Infusion - Tack Tile Disfunction B | An AdamFX n Martin Infusion 2 flexi | None found | No |
| 16 | cope + martin - mother-of-pearl | cope + martin | None found | No |
| 17 | Cope - The Neverending Explosion of Red Liquid Fire | Cope | None found | No |
| 18 | Eo.S. + Phat - cubetrace - v2 | Eo.S. + Phat | None found | No |
| 19 | Eo.S. + Zylot - skylight (Stained Glass Majesty mix) | Eo.S. + Zylot | None found | No |
| 20 | Eo.S. - glowsticks v2 05 and proton lights (+Krash′s beat code) \_Phat\_remix02b | Eo.S. | None found | No |
| 21 | fiShbRaiN + Flexi - witchcraft 2.0 | fiShbRaiN + Flexi | None found | No |
| 22 | flexi + amandio c - organic \[random mashup\] | flexi + amandio c | None found | No |
| 23 | flexi + amandio c - organic12-3d-2.milk | flexi + amandio c | None found | No |
| 24 | Flexi + amandio c - piercing 05 - Kopie (2) - Kopie | Flexi + amandio c | None found | No |
| 25 | flexi + fishbrain - neon mindblob grafitti | flexi + fishbrain | None found | No |
| 26 | flexi + geiss - pogo cubes vs. tokamak vs. game of life \[stahls jelly 4.5 finish\] | flexi + geiss | None found | No |
| 27 | Flexi + Martin - astral projection | Flexi + Martin | None found | No |
| 28 | Flexi + Martin - cascading decay swing | Flexi + Martin | None found | No |
| 29 | Flexi + stahlregen - jelly showoff parade | Flexi + stahlregen | None found | No |
| 30 | Flexi - alien fish pond | Flexi | None found | No |
| 31 | Flexi - area 51 | Flexi | None found | No |
| 32 | flexi - bouncing balls \[double mindblob neon mix\] | flexi | None found | No |
| 33 | Flexi - infused with the spiral | Flexi | None found | No |
| 34 | Flexi - mindblob \[shiny mix\] | Flexi | None found | No |
| 35 | Flexi - mindblob mix | Flexi | None found | No |
| 36 | flexi - mom, why the sky looks different today | flexi | None found | No |
| 37 | flexi - patternton, district of media, capitol of the united abstractions of fractopia | flexi | None found | No |
| 38 | Flexi - predator-prey-spirals | Flexi | None found | No |
| 39 | Flexi - smashing fractals \[acid etching mix\] | Flexi | None found | No |
| 40 | flexi - swing out on the spiral | flexi | None found | No |
| 41 | Flexi - truly soft piece of software - this is generic texturing (Jelly) | Flexi | None found | No |
| 42 | flexi - what is the matrix | flexi | None found | No |
| 43 | Flexi, fishbrain, Geiss + Martin - tokamak witchery | Flexi, fishbrain, Geiss + Martin | None found | No |
| 44 | Flexi, martin + geiss - dedicated to the sherwin maxawow | Flexi, martin + geiss | None found | No |
| 45 | Fumbling\_Foo & Flexi, Martin, Orb, Unchained - Star Nova v7b | Fumbling\_Foo & Flexi, Martin, Orb, Unchained | None found | No |
| 46 | Geiss + Flexi + Martin - disconnected | Geiss + Flexi + Martin | None found | No |
| 47 | Geiss - Cauldron - painterly 2 (saturation remix) | Geiss | None found | No |
| 48 | Geiss - Reaction Diffusion 2 | Geiss | None found | No |
| 49 | Geiss - Spiral Artifact | Geiss | None found | No |
| 50 | Geiss - Thumb Drum | Geiss | None found | No |
| 51 | Geiss, Flexi + Stahlregen - Thumbdrum Tokamak \[crossfiring aftermath jelly mashup\] | Geiss, Flexi + Stahlregen | None found | No |
| 52 | Goody - The Wild Vort | Goody | None found | No |
| 53 | high-altitude basket unraveling - singh grooves nitrogen argon nz+ | (not named) | None found | No |
| 54 | Idiot - Star Of Annon | Idiot | None found | No |
| 55 | Krash + Illusion - Spiral Movement | Krash + Illusion | None found | No |
| 56 | martin + flexi - diamond cutter \[prismaticvortex.com\] - camille - i wish i wish i wish i was constrained | martin + flexi | None found | No |
| 57 | Martin - acid wiring | Martin | None found | No |
| 58 | martin - angel flight | martin | None found | No |
| 59 | martin - another kind of groove | martin | None found | No |
| 60 | martin - bombyx mori | martin | None found | No |
| 61 | martin - castle in the air | martin | None found | No |
| 62 | martin - chain breaker | martin | None found | No |
| 63 | Martin - charisma | Martin | None found | No |
| 64 | martin - disco mix 4 | martin | None found | No |
| 65 | martin - extreme heat | martin | None found | No |
| 66 | martin - frosty caves 2 | martin | None found | No |
| 67 | martin - fruit machine | martin | None found | No |
| 68 | martin - ghost city | martin | None found | No |
| 69 | martin - glass corridor | martin | None found | No |
| 70 | martin - infinity (2010 update) | martin | None found | No |
| 71 | Martin - liquid arrows | Martin | None found | No |
| 72 | martin - mandelbox explorer - high speed demo version | martin | None found | No |
| 73 | martin - mucus cervix | martin | None found | No |
| 74 | Martin - QBikal - Surface Turbulence IIb | Martin | None found | No |
| 75 | martin - reflections on black tiles | martin | None found | No |
| 76 | martin - stormy sea (2010 update) | martin | None found | No |
| 77 | martin - The Bridge of Khazad-Dum | martin | None found | No |
| 78 | martin - witchcraft reloaded | martin | None found | No |
| 79 | martin \[shadow harlequins shape code\] - fata morgana | martin \[shadow harlequins shape code\] | None found | No |
| 80 | martin, flexi, fishbrain + sto - enterstate \[random mashup\] | martin, flexi, fishbrain + sto | None found | No |
| 81 | Milk Artist At our Best - FED - SlowFast Ft AdamFX n Martin - HD CosmoFX | Milk Artist At our Best | None found | No |
| 82 | ORB - Waaa | ORB | None found | No |
| 83 | Phat+fiShbRaiN+Eo.S\_Mandala\_Chasers\_remix | Phat + fiShbRaiN + Eo.S. | None found | No |
| 84 | Rovastar + Loadus + Geiss - FractalDrop (Triple Mix) | Rovastar + Loadus + Geiss | None found | No |
| 85 | Rovastar - Oozing Resistance | Rovastar | None for the preset ([S3](#s3): in a source zip whose licence covers Nullsoft’s code only) | No |
| 86 | sawtooth grin roam | (not named) | None found | No |
| 87 | shifter - dark tides bdrv mix 2 | shifter | None found | No |
| 88 | suksma - heretical crosscut playpen | suksma | None found | No |
| 89 | suksma - Rovastar - Sunflower Passion (Enlightment Mix)\_Phat\_edit + flexi und martin shaders - circumflex in character classes in regular expression | suksma | None found | No |
| 90 | suksma - uninitialized variabowl (hydroponic chronic) | suksma | None found | No |
| 91 | suksma - vector exp 1 - couldn′t not | suksma | None found | No |
| 92 | TonyMilkdrop - Leonardo Da Vinci's Balloon \[Flexi - merry-go-round + techstyle\] | TonyMilkdrop | None found | No |
| 93 | TonyMilkdrop - Magellan's Nebula \[Flexi - you enter first + multiverse\] | TonyMilkdrop | None found | No |
| 94 | Unchained & Rovastar - Wormhole Pillars (Hall of Shadows mix) | Unchained & Rovastar | None found | No |
| 95 | Unchained - Rewop | Unchained | None found | No |
| 96 | Unchained - Unified Drag 2 | Unchained | None for the preset ([S3](#s3): in a source zip whose licence covers Nullsoft’s code only) | No |
| 97 | yin - 191 - Temporal singularities | yin | None found | No |
| 98 | Zylot - Paint Spill (Music Reactive Paint Mix) | Zylot | None found | No |
| 99 | Zylot - Star Ornament | Zylot | None found | No |
| 100 | Zylot - True Visionary (Final Mix) | Zylot | None found | No |

## Adding a preset later

Add its row here with the licence and a source URL that quotes it; import its converted JSON in `src/viz/presets.ts` and raise `MILKDROP_PRESETS` in `src/shared/layout.ts`; and credit it (author, name, licence, source) in the third-party notices, through an `inside` entry for `butterchurn-presets` in `scripts/licenses-inside.json` (ADR-557).
