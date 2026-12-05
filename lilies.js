// ASCII Lilies
// ------------
// A bouquet of lilies (with ruscus greenery and baby's breath) that grows and
// blooms over about 15 seconds, drawn as coloured ASCII characters.
//
// The trick: every frame we paint the bouquet with normal canvas shapes onto a
// TINY hidden canvas, where one pixel = one character cell on screen. Then we
// read each pixel back and draw a character for it: bright pixels get "dense"
// characters like @ and #, dim pixels get light ones like . and :, and each
// character is coloured with its pixel's colour.

(() => {
  'use strict';

  // ======================================================================
  // 1. Settings
  // ======================================================================

  const GLYPHS = ' .:-=+*cxoaX#%&@';   // from darkest to brightest
  const SCENE_W = 1000;                // the bouquet is designed in a 1000 x 1100 "world"
  const SCENE_H = 1100;
  const FRAME_MS = 1000 / 30;          // about 30 frames per second

  // When each part of the bloom happens (in seconds from the start).
  const TIMING = {
    stemRise: 2.6,      // how long a stem takes to grow to full height
    leavesFrom: 1.0,
    ruscusFrom: 0.6,
    budsFrom: 2.2,
    blushFrom: 3.6,     // buds start turning from green to pink
    gypFrom: 2.4,       // baby's breath starts branching
    openFrom: 5.0,      // the first lily starts opening
    openStagger: 0.85,  // gap between one lily opening and the next
    openLength: 3.2,    // how long one lily takes to open fully
    ribbonFrom: 2.0,    // the pink bow appears around the stems
    petalsFrom: 9.0,    // light pink petals start drifting down
    sparklesFrom: 10.0, // little stars start twinkling around the bouquet
  };

  // Every lily that opens fully fades to this light pink at the end of its bloom.
  // To keep a colour set's own colour instead, put  fullBloom: null  in that set.
  const LIGHT_PINK = { body: '#ffc4d6', tip: '#ffe4ec' };

  // Colour schemes. Press P to cycle through them.
  const COLOUR_SETS = [
    { // pink lilies
      petals: ['#f29bb3'], tip: '#fbc6d4', blush: '#d89ca8', throat: '#c6da76',
      groove: 'rgba(165,40,80,0.45)', pollen: '#4b1e10', freckles: true,
    },
    { // white lilies
      petals: ['#f5f1e8'], tip: '#ffffff', blush: '#d6dabe', throat: '#c6d678',
      groove: 'rgba(120,130,90,0.4)', pollen: '#8a3b17', freckles: false,
    },
    { // mixed garden: every flower gets a different colour
      petals: ['#e3263c', '#d14ca8', '#ef8b2c', '#e8c53e', '#f0e3c5', '#f29bb3'], tip: null,
      blush: '#c88b7b', throat: '#e6cf6e', groove: 'rgba(80,10,20,0.45)', pollen: '#3a170a', freckles: true,
    },
    { // hot pink lilies (a deeper, brighter pink with darker centres)
      petals: ['#ff3d8b', '#f0529c', '#ff6fa8'], tip: '#ffb3d1', blush: '#e07a9f', throat: '#e8e07a',
      groove: 'rgba(120,0,50,0.5)', pollen: '#3a0f12', freckles: true,
    },
  ];

  // ======================================================================
  // 2. Small maths helpers
  // ======================================================================

  // Seeded random numbers (xorshift), so the bouquet looks the same every run.
  function makeRandom(seed) {
    let s = seed >>> 0 || 1;
    return () => {
      s ^= s << 13; s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5; s >>>= 0;
      return s / 4294967296;
    };
  }

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const deg = (d) => (d * Math.PI) / 180;

  // 0 before `start`, 1 after `start + length`, a straight ramp in between.
  const phase = (time, start, length) => clamp((time - start) / length, 0, 1);

  // Easing curves make movement start/stop gently instead of linearly.
  const easeOut = (t) => 1 - (1 - t) ** 3;
  const easeInOut = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
  const smoothstep = (a, b, t) => {
    const x = clamp((t - a) / (b - a), 0, 1);
    return x * x * (3 - 2 * x);
  };

  function shuffle(list, rand) {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  }

  // Colours: '#rrggbb' -> [r, g, b], and blending two colours together.
  function toRgb(c) {
    if (Array.isArray(c)) return c;
    const n = parseInt(c.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function blend(a, b, t) {
    const A = toRgb(a), B = toRgb(b);
    return [0, 1, 2].map((i) => Math.round(lerp(A[i], B[i], t)));
  }
  const css = (rgb) => `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;

  // A cubic Bezier curve is 4 points: start, two "pull" points, end.
  // bezierPoint gives the point a fraction t (0..1) of the way along it.
  function bezierPoint(p, t) {
    const u = 1 - t;
    const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    return [
      a * p[0][0] + b * p[1][0] + c * p[2][0] + d * p[3][0],
      a * p[0][1] + b * p[1][1] + c * p[2][1] + d * p[3][1],
    ];
  }
  // Direction of the curve at t (used to point leaves the right way).
  function bezierAngle(p, t) {
    const a = bezierPoint(p, Math.max(0, t - 0.01));
    const b = bezierPoint(p, Math.min(1, t + 0.01));
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  }

  // ======================================================================
  // 3. Building the bouquet (done once)
  // ======================================================================
  // We only store numbers here (positions, sizes, start times). Nothing is
  // drawn yet; the drawing code reads these every frame.

  function buildBouquet() {
    const rand = makeRandom(20240611);
    const bouquet = { stems: [], leaves: [], buds: [], sprigs: [], sprays: [] };

    // Where each lily stem ends: [x, y, how many extra buds on side stalks]
    const STEM_TIPS = [
      [310, 470, 2], [395, 360, 2], [500, 300, 3], [600, 350, 2],
      [700, 420, 2], [740, 500, 1], [350, 560, 1], [650, 560, 1],
    ];

    for (const [tipX, tipY, sideBuds] of STEM_TIPS) {
      // every stem starts from the gathered bunch at the bottom middle
      const baseX = 485 + rand() * 30;
      const curve = [
        [baseX, 1090],
        [baseX + (tipX - baseX) * 0.1, 860],
        [lerp(baseX, tipX, 0.7), tipY + 220],
        [tipX, tipY],
      ];
      const stem = { curve, start: rand() * 0.4 };
      bouquet.stems.push(stem);

      const lean = (tipX - 500) * 0.1; // outer stems lean outwards (degrees)

      // long thin leaves, alternating left/right up the middle of the stem
      const leafCount = 5 + Math.floor(rand() * 3);
      for (let i = 0; i < leafCount; i++) {
        const at = 0.22 + (i / leafCount) * 0.5 + rand() * 0.04;
        bouquet.leaves.push({
          stem, at,
          side: i % 2 ? 1 : -1,
          length: 85 + rand() * 55,
          width: 13 + rand() * 6,
          angle: deg(28 + rand() * 26),
          start: TIMING.leavesFrom + at * 1.5 + rand() * 0.3,
          light: rand() > 0.5,
        });
      }

      // one bud right at the tip...
      bouquet.buds.push({ stem, at: 1, stalk: null, heading: deg(-90 + lean + (rand() - 0.5) * 10) });

      // ...and a few more on short side stalks just below it
      for (let k = 0; k < sideBuds; k++) {
        const side = k % 2 ? 1 : -1;
        const at = 0.82 + rand() * 0.12;
        const from = bezierPoint(curve, at);
        const heading = deg(-90 + lean + side * (30 + rand() * 25));
        const len = 40 + rand() * 45;
        const to = [from[0] + Math.cos(heading) * len, from[1] + Math.sin(heading) * len];
        const stalk = [
          from,
          [lerp(from[0], to[0], 0.3), from[1] - len * 0.35],
          [lerp(from[0], to[0], 0.8), lerp(from[1], to[1], 0.7)],
          to,
        ];
        bouquet.buds.push({ stem, at, stalk, heading });
      }
    }

    // Decide what each bud does. Like a real bunch, not all of them open:
    // 7 open fully, 4 only blush and crack open a little, the rest stay green.
    shuffle(bouquet.buds.slice(), rand).forEach((bud, rank) => {
      bud.length = 120 + rand() * 40;
      bud.width = 19 + rand() * 5;
      bud.flatten = 0.6 + rand() * 0.25;   // open flowers are seen slightly from the side
      bud.twist = (rand() - 0.5) * 0.8;
      bud.droop = deg((bud.heading > deg(-90) ? 1 : -1) * (15 + rand() * 20));
      bud.colourIndex = rank;
      bud.jitter = Array.from({ length: 12 }, rand); // small per-flower variations
      bud.growFrom = TIMING.budsFrom + rand() * 1.2;

      if (rank < 7) {
        bud.maxOpen = 1;
        bud.maxBlush = 1;
        bud.openFrom = TIMING.openFrom + rank * TIMING.openStagger + rand() * 0.3;
      } else if (rank < 11) {
        bud.maxOpen = 0.08;
        bud.maxBlush = 0.8;
        bud.openFrom = TIMING.openFrom + 2 + rand() * 4;
      } else {
        bud.maxOpen = 0;
        bud.maxBlush = 0.1 + rand() * 0.2;
        bud.openFrom = Infinity;
        bud.length *= 0.75;
      }
    });

    addRuscus(bouquet, rand);
    addBabysBreath(bouquet, rand);
    addDecorations(bouquet, rand);
    return bouquet;
  }

  // Extra prettiness: drifting petals and twinkling sparkles.
  function addDecorations(bouquet, rand) {
    bouquet.fallingPetals = Array.from({ length: 14 }, () => ({
      x: 250 + rand() * 500,          // where it starts across the bouquet
      delay: rand() * 6,              // so they don't all fall together
      speed: 70 + rand() * 50,        // world units per second
      size: 16 + rand() * 8,
      spin: (rand() - 0.5) * 3,
      swing: 20 + rand() * 30,        // how far it rocks side to side
      light: rand() > 0.5,
    }));
    bouquet.sparkles = Array.from({ length: 26 }, () => {
      const angle = rand() * Math.PI * 2;
      const dist = 330 + rand() * 170; // in a ring around the flowers
      return {
        x: 500 + Math.cos(angle) * dist,
        y: 470 + Math.sin(angle) * dist * 0.85,
        rate: 1.2 + rand() * 1.8,
        offset: rand() * Math.PI * 2,
        size: 22 + rand() * 14,
      };
    });
  }

  // Ruscus: long arching sprigs with glossy leaves alternating along them.
  function addRuscus(bouquet, rand) {
    const SPRIG_ENDS = [[210, 560], [270, 340], [420, 215], [600, 205], [750, 320], [810, 560]];
    for (const end of SPRIG_ENDS) {
      const base = [490 + rand() * 20, 820 - rand() * 40];
      const bend = (rand() - 0.5) * Math.hypot(end[0] - base[0], end[1] - base[1]) * 0.3;
      const curve = [
        base,
        [lerp(base[0], end[0], 0.33) + bend, lerp(base[1], end[1], 0.33)],
        [lerp(base[0], end[0], 0.7) + bend * 0.5, lerp(base[1], end[1], 0.7)],
        end,
      ];
      const leaves = [];
      let i = 0;
      for (let at = 0.2 + rand() * 0.08; at <= 1; at += 0.075 + rand() * 0.035, i++) {
        leaves.push({ at, side: i % 2 ? 1 : -1, length: 34 + rand() * 18, width: 10 + rand() * 4, light: rand() > 0.5 });
      }
      leaves.push({ at: 1, side: 0, length: 46 + rand() * 16, width: 11, light: rand() > 0.5 }); // leaf at the very tip
      bouquet.sprigs.push({ curve, leaves, start: TIMING.ruscusFrom + rand() * 0.8 });
    }
  }

  // Baby's breath: a thin stem that forks again and again (a recursive tree),
  // with tiny white puffs on the twig ends.
  function addBabysBreath(bouquet, rand) {
    const SPRAY_CENTRES = [
      [340, 460], [660, 430], [500, 330], [280, 610], [740, 610],
      [450, 610], [590, 640], [400, 340], [620, 340], [520, 520],
    ];
    SPRAY_CENTRES.forEach(([cx, cy], n) => {
      const base = [485 + rand() * 30, 1000 + rand() * 60];
      const outward = Math.atan2(cy - 620, cx - 500); // direction away from the bouquet's middle
      const twigs = [];
      const puffs = [];

      // `delay` = seconds after the spray starts that this twig begins to grow
      function fork(x, y, angle, len, depth, delay) {
        const x2 = x + Math.cos(angle) * len;
        const y2 = y + Math.sin(angle) * len;
        twigs.push({ x, y, x2, y2, delay, width: 1.5 + depth * 0.8 });
        const next = delay + 0.18;

        if (depth === 0) { // twig end: a little cluster of flowers
          puffs.push({ x: x2, y: y2, size: 4.5 + rand() * 3.5, delay: next + rand() * 0.3, count: 2 + Math.floor(rand() * 2) });
          return;
        }
        if (depth < 3 && rand() < 0.75) {
          puffs.push({ x: x2, y: y2, size: 3.5 + rand() * 2.5, delay: next + rand() * 0.3, count: 1 });
        }
        const children = rand() < 0.45 ? 3 : 2;
        for (let k = 0; k < children; k++) {
          const spread = deg(lerp(-70, 70, k / (children - 1)) + (rand() - 0.5) * 30);
          const dir = lerp(angle + spread, outward, 0.25); // keep the cloud round
          fork(x2, y2, dir, len * (0.4 + rand() * 0.45), depth - 1, next);
        }
      }

      const mainStem = [base, [lerp(base[0], cx, 0.2), lerp(base[1], cy, 0.5)], [lerp(base[0], cx, 0.8), cy + 60], [cx, cy + 40]];
      fork(cx, cy + 40, outward * 0.5 - Math.PI / 4, 40 + rand() * 10, 4, 0.6);
      bouquet.sprays.push({
        mainStem, twigs, puffs,
        start: TIMING.gypFrom + n * 0.12 + rand() * 0.4,
        inFront: n % 2 === 1, // half the sprays sit in front of the lilies, half behind
      });
    });
  }

  // ======================================================================
  // 4. Drawing the bouquet at a moment in time
  // ======================================================================

  let clock = 0; // seconds since the bloom started; set each frame

  // A gentle breeze: points higher up move more, so the bunch bends together.
  function wind(x, y) {
    const height = clamp((1090 - y) / 800, 0, 1);
    const dx = Math.sin(clock * 0.9 + y * 0.006) * 8 + Math.sin(clock * 0.43 + x * 0.004) * 4;
    return [x + dx * height, y];
  }

  // Stroke part of a Bezier curve (from 0 up to `upTo`), so stems can "grow".
  function strokeAlong(ctx, curve, upTo, width, colour) {
    if (upTo <= 0) return;
    const STEPS = 36;
    ctx.beginPath();
    for (let i = 0; i <= STEPS; i++) {
      const [x, y] = wind(...bezierPoint(curve, (upTo * i) / STEPS));
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.lineWidth = width;
    ctx.strokeStyle = colour;
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  // Move the canvas origin to a point on a curve (with wind) and rotate.
  function placeOnCurve(ctx, curve, at, extraAngle) {
    const [x, y] = wind(...bezierPoint(curve, at));
    ctx.translate(x, y);
    ctx.rotate(bezierAngle(curve, at) + extraAngle);
  }

  // A pointed leaf shape lying along the +x axis, tip bent sideways by `bend`.
  function leafPath(ctx, len, wid, bend, waist = 0.3) {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(len * waist, -wid, len * 0.7, -wid * 0.8 + bend * 0.5, len, bend);
    ctx.bezierCurveTo(len * 0.7, wid * 0.8 + bend * 0.5, len * waist, wid, 0, 0);
  }

  const stemGrowth = (stem) => easeInOut(phase(clock, stem.start, TIMING.stemRise));

  function drawStemLeaf(ctx, leaf) {
    const grow = easeOut(phase(clock, leaf.start, 1.4));
    if (!grow) return;
    const len = leaf.length * grow;
    const wid = leaf.width * (0.4 + 0.6 * grow);
    const bend = leaf.side * len * 0.18;

    ctx.save();
    placeOnCurve(ctx, leaf.stem.curve, leaf.at, leaf.side * leaf.angle * (0.4 + 0.6 * grow));
    leafPath(ctx, len, wid, bend);
    const shade = ctx.createLinearGradient(0, 0, len, 0);
    shade.addColorStop(0, '#2e6e22');
    shade.addColorStop(0.5, leaf.light ? '#4c9a2e' : '#3f8a2a');
    shade.addColorStop(1, '#78bc44');
    ctx.fillStyle = shade;
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.55)'; // dark outline keeps leaves separate in ASCII
    ctx.lineWidth = 5;
    ctx.stroke();
    // midrib
    ctx.strokeStyle = 'rgba(20,60,15,0.8)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(len * 0.6, bend * 0.3, len * 0.95, bend * 0.95);
    ctx.stroke();
    ctx.restore();
  }

  function drawRuscus(ctx, bouquet) {
    for (const sprig of bouquet.sprigs) {
      const grow = easeOut(phase(clock, sprig.start, 2.2));
      if (!grow) continue;
      strokeAlong(ctx, sprig.curve, grow, 4, '#4f7a34');

      for (const leaf of sprig.leaves) {
        const g = easeOut(phase(grow, leaf.at - 0.04, 0.22)); // leaf appears once the stem reaches it
        if (!g) continue;
        const len = leaf.length * g, wid = leaf.width * g;
        ctx.save();
        placeOnCurve(ctx, sprig.curve, leaf.at, leaf.side * deg(38));
        leafPath(ctx, len, wid, leaf.side * len * 0.08, 0.25);
        const shade = ctx.createLinearGradient(0, -wid, len, wid);
        shade.addColorStop(0, leaf.light ? '#356a2c' : '#2c5f30');
        shade.addColorStop(0.55, leaf.light ? '#5aa046' : '#4c9240');
        shade.addColorStop(1, '#3a7436');
        ctx.fillStyle = shade;
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.6)';
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(150,190,110,0.5)'; // glossy highlight
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(len * 0.85, leaf.side * len * 0.06);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  function drawBabysBreath(ctx, bouquet, inFront) {
    for (const spray of bouquet.sprays) {
      if (spray.inFront !== inFront) continue;
      const p = phase(clock, spray.start, 3.2);
      if (!p) continue;
      strokeAlong(ctx, spray.mainStem, easeOut(Math.min(1, p * 3)), 3, '#6b8a4a');

      const since = p * 3.2 - 0.6; // seconds since the forking began
      ctx.strokeStyle = '#6f8f50';
      for (const twig of spray.twigs) {
        const g = clamp((since - twig.delay) / 0.25, 0, 1);
        if (!g) continue;
        const [x1, y1] = wind(twig.x, twig.y);
        const [x2, y2] = wind(twig.x2, twig.y2);
        ctx.lineWidth = twig.width;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(lerp(x1, x2, g), lerp(y1, y2, g));
        ctx.stroke();
      }
      for (const puff of spray.puffs) {
        const g = easeOut(clamp((since - puff.delay) / 0.5, 0, 1));
        if (!g) continue;
        const [x, y] = wind(puff.x, puff.y);
        const twinkle = 0.88 + 0.12 * Math.sin(clock * 2.5 + puff.x * 0.3);
        ctx.fillStyle = `rgba(252,250,244,${twinkle})`;
        for (let i = 0; i < puff.count; i++) {
          ctx.beginPath();
          ctx.arc(x + (i - (puff.count - 1) / 2) * puff.size * 0.9, y - (i % 2) * puff.size * 0.6, puff.size * g, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

  // How far along a bud is right now: grown, blushed, opened (each 0..1).
  function budProgress(bud) {
    return {
      grow: easeOut(phase(clock, bud.growFrom, 2.2)),
      blush: smoothstep(0, 1, phase(clock, TIMING.blushFrom + (bud.growFrom - TIMING.budsFrom), 2.5)) * bud.maxBlush,
      open: easeInOut(phase(clock, bud.openFrom, TIMING.openLength)) * bud.maxOpen,
      // 0 -> 1 over the 2 seconds after the lily has opened fully
      fade: bud.maxOpen === 1 ? smoothstep(0, 1, phase(clock, bud.openFrom + TIMING.openLength, 2)) : 0,
    };
  }

  // One lily petal (a "tepal") lying along +x. Six of them stacked together
  // make the closed club-shaped bud; when open they fan into a star and the
  // tips curl back.
  function drawTepal(ctx, len, wid, look, open, curl, jitter) {
    const curlAmount = smoothstep(0.45, 1, open);
    const tipX = len * (1 - 0.12 * curlAmount);
    const tipY = curl * wid * 1.6 * curlAmount;

    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(len * 0.3, -wid * 0.85, len * 0.72, -wid * 1.05 + tipY * 0.3, tipX, tipY);
    ctx.bezierCurveTo(len * 0.72, wid * 1.05 + tipY * 0.3, len * 0.3, wid * 0.85, 0, 0);
    const shade = ctx.createLinearGradient(0, 0, len, 0);
    shade.addColorStop(0, look.throat);
    shade.addColorStop(lerp(0.45, 0.22, open), look.body);
    shade.addColorStop(1, look.tip);
    ctx.fillStyle = shade;
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.65)';
    ctx.lineWidth = 6;
    ctx.stroke();

    // centre line: a green seam on the bud, a coloured groove on the open petal
    ctx.strokeStyle = open > 0.2 ? look.groove : 'rgba(40,70,20,0.55)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(len * 0.05, 0);
    ctx.quadraticCurveTo(len * 0.6, tipY * 0.2, tipX * 0.94, tipY * 0.9);
    ctx.stroke();

    // freckles near the centre of a fully open lily
    if (look.freckles && open > 0.6) {
      ctx.fillStyle = `rgba(110,15,40,${(open - 0.6) * 2})`;
      for (let i = 0; i < 4; i++) {
        ctx.beginPath();
        ctx.arc(len * (0.18 + jitter[i] * 0.22), (jitter[i + 4] - 0.5) * wid * 0.8, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function drawStamens(ctx, len, amount, bud, colours) {
    for (let i = 0; i < 6; i++) {
      const a = deg(-28 + i * 11);
      const l = len * 0.72 * amount * (0.92 + bud.jitter[i] * 0.16);
      const ex = Math.cos(a) * l, ey = Math.sin(a) * l;
      ctx.strokeStyle = '#d6dca8';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(l * 0.5, a * l * 0.3, ex, ey);
      ctx.stroke();
      ctx.fillStyle = colours.pollen; // anther
      ctx.beginPath();
      ctx.ellipse(ex, ey, 11, 4.5, a + Math.PI / 2, 0, Math.PI * 2);
      ctx.fill();
    }
    // pistil in the middle
    const pl = len * 0.82 * amount;
    ctx.strokeStyle = '#cfe0a0';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(pl, 0);
    ctx.stroke();
    ctx.fillStyle = '#86a83c';
    ctx.beginPath();
    ctx.arc(pl, 0, 7, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawBud(ctx, bud, colours) {
    // wait until the stem (and side stalk, if any) has grown far enough
    const stemDone = stemGrowth(bud.stem);
    if (bud.stalk) {
      if (stemDone < bud.at) return;
      const stalkGrow = easeOut(phase(clock, bud.stem.start + TIMING.stemRise * bud.at, 1.0));
      strokeAlong(ctx, bud.stalk, stalkGrow, 5, '#5f9a34');
      if (stalkGrow < 0.6) return;
    } else if (stemDone < 0.98) {
      return;
    }
    const { grow, blush, open, fade } = budProgress(bud);
    if (!grow) return;

    // colours: green bud -> dusty pink as it matures -> petal colour as it opens
    let petal = colours.petals[bud.colourIndex % colours.petals.length];
    let petalTip = colours.tip || blend(petal, '#ffffff', 0.25);
    const finalPink = colours.fullBloom === undefined ? LIGHT_PINK : colours.fullBloom;
    if (finalPink && fade > 0) { // fully bloomed: fade to light pink
      petal = blend(petal, finalPink.body, fade);
      petalTip = blend(petalTip, finalPink.tip, fade);
    }
    const opened = smoothstep(0.05, 0.45, open);
    const look = {
      body: css(blend(blend('#9cc63e', colours.blush, blush), petal, opened)),
      tip: css(blend(blend('#b4d860', colours.blush, blush), petalTip, opened)),
      throat: css(blend('#8fbf3a', colours.throat, open)),
      groove: colours.groove,
      freckles: colours.freckles,
    };

    const len = bud.length * (0.3 + 0.7 * grow) * (1 + 0.3 * open);
    const wid = bud.width * (0.6 + 0.4 * grow) * (1 + 1.4 * open);
    const [x, y] = wind(...(bud.stalk ? bud.stalk[3] : bezierPoint(bud.stem.curve, 1)));

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(bud.heading + bud.droop * open);   // open flowers nod outwards
    ctx.scale(1, lerp(1, bud.flatten, open));
    ctx.fillStyle = '#5f9a34';                    // little green knob at the base
    ctx.beginPath();
    ctx.ellipse(0, 0, 9, 7, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.rotate(bud.twist * open);

    // back petals first, front petals last, so they overlap properly
    for (const k of [3, 1, -1, 2, -2, 0]) {
      ctx.save();
      ctx.rotate(deg(k * 60) * open);
      const wobble = 1 + (bud.jitter[(k + 3) % 12] - 0.5) * 0.12 * open;
      const curl = k === 0 ? 0.3 : Math.sign(k) || 1;
      drawTepal(ctx, len * wobble, wid, look, open, curl, bud.jitter);
      ctx.restore();
    }

    const stamens = smoothstep(0.55, 1, open);
    if (stamens > 0) drawStamens(ctx, len, stamens, bud, colours);
    ctx.restore();
  }

  // Draw everything back to front.
  // A satin ribbon tied around the stems where they gather, with a bow.
  function drawRibbon(ctx) {
    const show = easeOut(phase(clock, TIMING.ribbonFrom, 1.2));
    if (!show) return;
    const [x, y] = wind(500, 885);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1.35 * show, 1.35 * show);
    ctx.lineJoin = 'round';
    const satin = (x0, y0, x1, y1) => {
      const g = ctx.createLinearGradient(x0, y0, x1, y1);
      g.addColorStop(0, '#e86f9a');
      g.addColorStop(0.5, '#ffc2d6');
      g.addColorStop(1, '#d9578a');
      return g;
    };
    const outline = () => { ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 4; ctx.stroke(); };

    // two tails hanging down
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(side * 6, 0);
      ctx.quadraticCurveTo(side * 30, 50, side * 22, 105);
      ctx.lineTo(side * 40, 95);
      ctx.quadraticCurveTo(side * 42, 45, side * 14, 0);
      ctx.closePath();
      ctx.fillStyle = satin(0, 0, side * 40, 100);
      ctx.fill();
      outline();
    }
    // band wrapped round the stems
    ctx.beginPath();
    ctx.roundRect(-42, -16, 84, 32, 8);
    ctx.fillStyle = satin(-42, -16, 42, 16);
    ctx.fill();
    outline();
    // two loops of the bow
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(side * 40, -55, side * 95, -30, side * 70, 8);
      ctx.bezierCurveTo(side * 55, 30, side * 20, 18, 0, 0);
      ctx.fillStyle = satin(0, -40, side * 80, 20);
      ctx.fill();
      outline();
    }
    // knot in the middle
    ctx.beginPath();
    ctx.ellipse(0, 0, 14, 12, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#ff9ec0';
    ctx.fill();
    outline();
    ctx.restore();
  }

  // Light pink petals that drift down and loop back to the top, forever.
  function drawFallingPetals(ctx, bouquet) {
    const fadeIn = phase(clock, TIMING.petalsFrom, 2);
    if (!fadeIn) return;
    const TOP = 250, BOTTOM = 1100;
    for (const petal of bouquet.fallingPetals) {
      const t = clock - TIMING.petalsFrom - petal.delay;
      if (t < 0) continue;
      const fallen = (t * petal.speed) % (BOTTOM - TOP); // % makes it wrap around
      const y = TOP + fallen;
      const x = petal.x + Math.sin(t * 1.3 + petal.delay) * petal.swing;
      // fade in at the top and out at the bottom so they don't pop
      const edge = Math.min(1, fallen / 80, (BOTTOM - y) / 120);
      ctx.save();
      ctx.globalAlpha = fadeIn * edge;
      ctx.translate(x, y);
      ctx.rotate(t * petal.spin);
      ctx.scale(1, 0.55 + 0.45 * Math.sin(t * 2 + petal.delay)); // looks like it's flipping
      ctx.beginPath();
      ctx.ellipse(0, 0, petal.size, petal.size * 0.55, 0, 0, Math.PI * 2);
      ctx.fillStyle = petal.light ? '#ffd3e1' : '#ffb1c9';
      ctx.fill();
      ctx.restore();
    }
  }

  // Four-pointed stars that softly twinkle on and off around the bouquet.
  function drawSparkles(ctx, bouquet) {
    const fadeIn = phase(clock, TIMING.sparklesFrom, 2);
    if (!fadeIn) return;
    for (const sp of bouquet.sparkles) {
      const glow = Math.max(0, Math.sin(clock * sp.rate + sp.offset)) ** 3 * fadeIn;
      if (glow < 0.05) continue;
      const r = sp.size * (0.5 + 0.5 * glow);
      ctx.save();
      ctx.translate(sp.x, sp.y);
      ctx.globalAlpha = glow;
      ctx.fillStyle = '#fff0f6';
      ctx.beginPath();
      for (let i = 0; i < 8; i++) { // alternate long points and short inner corners
        const a = (i * Math.PI) / 4;
        const d = i % 2 === 0 ? r : r * 0.3;
        ctx.lineTo(Math.cos(a) * d, Math.sin(a) * d);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  function drawBouquet(ctx, bouquet, colours) {
    drawSparkles(ctx, bouquet);
    drawRuscus(ctx, bouquet);
    drawBabysBreath(ctx, bouquet, false);
    for (const stem of bouquet.stems) strokeAlong(ctx, stem.curve, stemGrowth(stem), 9, '#5a9a30');
    for (const leaf of bouquet.leaves) drawStemLeaf(ctx, leaf);
    // closed buds first, then open flowers on top (most open last)
    const order = bouquet.buds
      .map((bud) => ({ bud, open: budProgress(bud).open }))
      .sort((a, b) => a.open - b.open || a.bud.openFrom - b.bud.openFrom || 0);
    for (const { bud } of order) drawBud(ctx, bud, colours);
    drawBabysBreath(ctx, bouquet, true);
    drawRibbon(ctx);
    drawFallingPetals(ctx, bouquet);
  }

  // ======================================================================
  // 5. The ASCII renderer
  // ======================================================================

  const screen = document.getElementById('screen');
  const screenCtx = screen.getContext('2d');
  const tiny = document.createElement('canvas'); // hidden: one pixel per character
  const tinyCtx = tiny.getContext('2d', { willReadFrequently: true });

  const grid = { cols: 0, rows: 0, cellW: 0, cellH: 0, pixelRatio: 1 };

  function fitToWindow() {
    const w = window.innerWidth, h = window.innerHeight;
    grid.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const fontSize = clamp(Math.floor(Math.min(w / 100, h / 85)), 5, 11);
    screenCtx.font = `bold ${fontSize}px Menlo, Consolas, "DejaVu Sans Mono", monospace`;
    grid.cellW = screenCtx.measureText('M').width || fontSize * 0.6;
    grid.cellH = fontSize;
    grid.cols = Math.ceil(w / grid.cellW);
    grid.rows = Math.ceil(h / grid.cellH);
    screen.width = Math.floor(w * grid.pixelRatio);
    screen.height = Math.floor(h * grid.pixelRatio);
    tiny.width = grid.cols;
    tiny.height = grid.rows;
    screenCtx.font = `bold ${fontSize}px Menlo, Consolas, "DejaVu Sans Mono", monospace`; // resizing resets the font
  }

  function renderFrame(bouquet, colours) {
    const { cols, rows, cellW, cellH, pixelRatio } = grid;

    // --- step 1: paint the bouquet into the tiny canvas ---
    // Characters are taller than they are wide, so squash the picture
    // vertically by that ratio or the flowers would look stretched.
    const aspect = cellH / cellW;
    const scale = Math.min(cols / SCENE_W, (rows * aspect) / SCENE_H) * 0.96;
    tinyCtx.setTransform(1, 0, 0, 1, 0, 0);
    tinyCtx.fillStyle = '#000';
    tinyCtx.fillRect(0, 0, cols, rows);
    tinyCtx.setTransform(scale, 0, 0, scale / aspect,
      (cols - SCENE_W * scale) / 2, (rows - (SCENE_H * scale) / aspect) / 2);
    drawBouquet(tinyCtx, bouquet, colours);
    const pixels = tinyCtx.getImageData(0, 0, cols, rows).data;

    // --- step 2: clear the screen and add a soft blurred glow underneath ---
    screenCtx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    screenCtx.fillStyle = '#000';
    screenCtx.fillRect(0, 0, screen.width, screen.height);
    screenCtx.save();
    screenCtx.globalAlpha = 0.5;
    screenCtx.filter = `blur(${Math.round(cellH * 0.4)}px)`;
    screenCtx.imageSmoothingEnabled = true;
    screenCtx.drawImage(tiny, 0, 0, cols * cellW, rows * cellH);
    screenCtx.restore();

    // --- step 3: one coloured character per pixel ---
    screenCtx.textBaseline = 'top';
    const top = GLYPHS.length - 1;
    const tick = Math.floor(clock * 8); // changes 8 times a second, for shimmer
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const i = (row * cols + col) * 4;
        const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
        const brightest = Math.max(r, g, b);
        if (brightest < 14) continue; // background: leave empty

        const v = brightest / 255;
        // a pseudo-random +/-1 on about 1 in 7 cells makes the glyphs flicker a little
        const hash = ((col * 73856093) ^ (row * 19349663) ^ (tick * 83492791)) >>> 0;
        const flicker = hash % 7 === 0 ? (hash & 8 ? 1 : -1) : 0;
        const glyph = clamp(Math.round(v ** 0.7 * top) + flicker, 1, top);

        // brighten dim colours so they stay readable as text
        const boost = Math.min(1.25, (40 + 215 * v) / brightest);
        const R = Math.min(255, r * boost) & 0xf8;
        const G = Math.min(255, g * boost) & 0xf8;
        const B = Math.min(255, b * boost) & 0xf8;
        screenCtx.fillStyle = `rgb(${R},${G},${B})`;
        screenCtx.fillText(GLYPHS[glyph], col * cellW, row * cellH);
      }
    }
  }

  // ======================================================================
  // 6. Animation loop and controls
  // ======================================================================

  const bouquet = buildBouquet();
  let colourSet = 0;
  let startedAt = performance.now();
  let lastFrame = 0;

  function tick(now) {
    requestAnimationFrame(tick);
    if (now - lastFrame < FRAME_MS) return; // cap at ~30 fps
    lastFrame = now;
    clock = (now - startedAt) / 1000;
    renderFrame(bouquet, COLOUR_SETS[colourSet]);
  }

  const replay = () => { startedAt = performance.now(); };

  window.addEventListener('resize', fitToWindow);
  screen.addEventListener('click', replay);
  window.addEventListener('keydown', (e) => {
    const key = e.key.toLowerCase();
    if (key === ' ' || key === 'r') replay();
    if (key === 'p') {
      colourSet = (colourSet + 1) % COLOUR_SETS.length;
      replay();
    }
  });

  // URL options: ?p=1 picks the colour set, ?t=8 starts 8 seconds in
  const params = new URLSearchParams(location.search);
  if (params.has('p')) colourSet = clamp(parseInt(params.get('p'), 10) || 0, 0, COLOUR_SETS.length - 1);
  if (params.has('t')) startedAt -= (parseFloat(params.get('t')) || 0) * 1000;

  // ======================================================================
  // 7. Background song
  // ======================================================================
  // Plays song.mp3 (put it in the same folder as index.html) on a loop in the
  // background. There are no buttons or players on screen.
  // If there is no song.mp3 (like on the public GitHub link, where the full
  // song can't be uploaded), it plays Apple Music's official 30-second preview
  // of "We Found Love" instead, streamed from Apple's own servers.
  // Browsers don't allow sound until the viewer has clicked, tapped or pressed
  // a key on the page, so the song starts on that first click or key press,
  // and the bloom restarts so the flowers open with the music.

  const APPLE_PREVIEW = 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview211/v4/b0/4a/30/b04a30d4-edb9-a31c-2a0d-255c9c0a1b23/mzaf_6763945702626450264.plus.aac.p.m4a';
  const APPLE_PAGE = 'https://music.apple.com/us/album/we-found-love-feat-calvin-harris/1440758930?i=1440758945';

  const song = new Audio('song.mp3');
  song.loop = true;
  let usingPreview = false;

  function switchToPreview() {
    if (usingPreview) return;
    usingPreview = true;
    song.src = APPLE_PREVIEW;
    // a small credit for the preview, as Apple asks
    const credit = document.createElement('a');
    credit.id = 'credit';
    credit.href = APPLE_PAGE;
    credit.target = '_blank';
    credit.rel = 'noopener';
    credit.textContent = '♪ We Found Love – Rihanna ft. Calvin Harris · preview via Apple Music';
    document.body.appendChild(credit);
    if (songStarted) song.play().catch(() => {});
  }
  song.addEventListener('error', switchToPreview); // song.mp3 missing
  song.volume = 0.8;
  let songStarted = false;

  function startSong() {
    if (songStarted) return;
    songStarted = true;
    song.play().then(replay).catch(() => { songStarted = false; }); // try again next click if blocked
  }
  window.addEventListener('pointerdown', startSong);
  window.addEventListener('keydown', startSong);

  // Pause when the tab is hidden, carry on when it comes back.
  document.addEventListener('visibilitychange', () => {
    if (!songStarted) return;
    if (document.hidden) song.pause(); else song.play().catch(() => {});
  });

  fitToWindow();
  requestAnimationFrame(tick);
})();
