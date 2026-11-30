import { describe, expect, it } from 'vitest';
import { testApp } from '../minecraft/testing';
import { parseProject, serializeProject } from '../project';
import { activeDoc } from '../state';
import { anchorFor, parseTime, resolveTime, sentenceAt } from './anchors';
import { clipGainAt, duckGainAt, envelopeAt, mergeSpans, mixPlan } from './audio';
import { importTiming, newEpisode, parseTiming, readEpisode, resolveEpisode, sceneTimeAt, shotAt, shotCameraAt } from './episode';
import { blendPose, figureTransforms, JOINTS, POSES } from './figure';
import { gableRoof, generateAsset, generatorKinds, GENERATORS, generatorValues } from './generators';
import { overlayItems, projectPoint } from './overlays';
import { storyboardApproved, storyboardSamples, syncFrames } from './storyboard';
import { defaultSeriesFormat, ruleColor } from './styles';
import type { Episode, Timing } from './types';

const timing: Timing = {
  sentences: [
    { text: 'Das ist Detlef.', t0: 0.5, t1: 2.0 },
    { text: 'Er misst nach.', t0: 2.5, t1: 4.0 },
    { text: 'Der Baum fällt.', t0: 5.0, t1: 7.0 },
  ],
  words: [
    { w: 'Das', t: 0.5, d: 0.3 },
    { w: 'ist', t: 0.8, d: 0.3 },
    { w: 'Detlef.', t: 1.1, d: 0.9 },
  ],
};

const episodeWith = (changes: Partial<Episode>): Episode => ({ ...newEpisode(), timing, ...changes });

describe('time anchors', () => {
  it('parses seconds, sentence and word anchors with edges and offsets', () => {
    expect(parseTime(12.5)).toEqual({ kind: 'seconds', seconds: 12.5 });
    expect(parseTime('3.25s')).toEqual({ kind: 'seconds', seconds: 3.25 });
    expect(parseTime('satz:16+0.2s')).toEqual({ kind: 'sentence', index: 16, edge: 'start', offset: 0.2 });
    expect(parseTime('sentence:2.end-0.5')).toEqual({ kind: 'sentence', index: 2, edge: 'end', offset: -0.5 });
    expect(parseTime('wort:3.mitte+300ms')).toEqual({ kind: 'word', index: 3, edge: 'mid', offset: 0.3 });
    expect(parseTime('ende-1s')).toEqual({ kind: 'end', offset: -1 });
    expect(() => parseTime('satz:0')).toThrow(/counted from 1/);
    expect(() => parseTime('later')).toThrow(/not a valid time/);
  });

  it('resolves anchors against the timing', () => {
    expect(resolveTime('satz:2', timing)).toBe(2.5);
    expect(resolveTime('satz:2+0.2s', timing)).toBeCloseTo(2.7);
    expect(resolveTime('satz:3.end', timing)).toBe(7);
    expect(resolveTime('satz:1.mid', timing)).toBe(1.25);
    expect(resolveTime('wort:3.end', timing)).toBeCloseTo(2.0);
    expect(resolveTime('ende', timing)).toBe(7);
    expect(() => resolveTime('satz:9', timing)).toThrow(/sentence 9, but the timing has 3 sentences/);
  });

  it('finds the sentence of a time and anchors a time to it', () => {
    expect(sentenceAt(timing, 0.2)).toBeNull();
    expect(sentenceAt(timing, 3)).toBe(2);
    expect(sentenceAt(timing, 4.5)).toBe(2);
    expect(anchorFor(timing, 3.2)).toBe('satz:2+0.7s');
    expect(anchorFor(timing, 5)).toBe('satz:3');
    expect(anchorFor(timing, 0.25)).toBe(0.25);
  });
});

describe('timing import', () => {
  it('reads and sorts a timing file and rejects nonsense', () => {
    const parsed = parseTiming(JSON.stringify({ sentences: [{ text: 'B', t0: 3, t1: 4 }, { text: 'A', t0: 1, t1: 2 }] }));
    expect(parsed.sentences.map((s) => s.text)).toEqual(['A', 'B']);
    expect(parsed.words).toEqual([]);
    expect(() => parseTiming('{')).toThrow(/not valid JSON/);
    expect(() => parseTiming({ sentences: [] })).toThrow(/neither sentences nor words/);
    expect(() => parseTiming({ sentences: [{ text: 'x', t0: 'a', t1: 1 }] })).toThrow(/Not a valid timing file/);
  });

  it('keeps anchored items on their sentences and re-anchors items given in seconds', () => {
    const episode = episodeWith({
      shots: [{ id: 's1', name: 'A', scene: 'stadt.tessel', from: 'satz:2', to: 'satz:3.end', sceneStart: 0 }],
      overlays: [{ id: 'o1', kind: 'label', from: 3.0, to: 'satz:2.end', text: 'Hallo' }],
      audio: [{ id: 'a1', kind: 'effect', path: 'krach.wav', at: 5.5, offset: 0, volume: 1, fadeIn: 0, fadeOut: 0, loop: false }],
    });
    // The new take: everything is spoken later and slower.
    const take2: Timing = { sentences: [{ text: 'Das ist Detlef.', t0: 1, t1: 3 }, { text: 'Er misst nach.', t0: 4, t1: 6 }, { text: 'Der Baum fällt.', t0: 8, t1: 11 }], words: [] };
    const { episode: next, reanchored } = importTiming(episode, take2);
    expect(reanchored).toBe(2);
    expect(next.overlays[0].from).toBe('satz:2+0.5s');
    expect(next.audio[0].at).toBe('satz:3+0.5s');
    const resolved = resolveEpisode(next);
    expect(resolved.shots[0]).toMatchObject({ start: 4, end: 11 });
    expect(resolved.overlays[0]).toMatchObject({ start: 4.5, end: 6 });
    expect(resolved.audio[0].start).toBe(8.5);
    expect(resolved.problems).toEqual([]);
    // Without re-anchoring, times in seconds stay where they were.
    expect(resolveEpisode(importTiming(episode, take2, false).episode).overlays[0].start).toBe(3);
  });

  it('reports anchors the new timing cannot resolve', () => {
    const episode = episodeWith({ overlays: [{ id: 'o1', kind: 'label', from: 'satz:3', to: 'satz:3.end', text: 'x' }] });
    const short: Timing = { sentences: [{ text: 'Nur einer.', t0: 0, t1: 1 }], words: [] };
    const resolved = resolveEpisode(importTiming(episode, short).episode);
    expect(resolved.overlays).toEqual([]);
    expect(resolved.problems[0]).toMatchObject({ id: 'o1', kind: 'overlay' });
  });
});

describe('episode timeline', () => {
  const episode = episodeWith({
    shots: [
      { id: 'a', name: 'A', scene: 'stadt', from: 0, to: 'satz:2', sceneStart: 10, camera: { position: [0, 0, 10], target: [0, 0, 0], fov: 40 }, cameraEnd: { position: [10, 0, 10], target: [0, 0, 0], fov: 60 } },
      { id: 'b', name: 'B', scene: 'karte', from: 'satz:2', to: 'ende', sceneStart: 0 },
    ],
    clips: [{ id: 'c', name: 'Fällen', scene: 'karte', at: 'satz:3', sceneFrom: 20, sceneTo: 21, speed: 2 }],
  });
  const resolved = resolveEpisode(episode);

  it('finds the shot, the scene time and the shot camera at a time', () => {
    expect(resolved.duration).toBe(7);
    expect(shotAt(resolved, 1)?.id).toBe('a');
    expect(shotAt(resolved, 2.5)?.id).toBe('b');
    expect(shotAt(resolved, 7)).toBeNull();
    expect(sceneTimeAt(resolved, shotAt(resolved, 1)!, 1)).toBe(11);
    expect(sceneTimeAt(resolved, shotAt(resolved, 3)!, 3)).toBe(0.5);
    // The clip plays at double speed from 20 s and holds at 21 s.
    expect(sceneTimeAt(resolved, shotAt(resolved, 5.25)!, 5.25)).toBe(20.5);
    expect(sceneTimeAt(resolved, shotAt(resolved, 6.5)!, 6.5)).toBe(21);
    const middle = shotCameraAt(resolved.shots[0], 1.25)!;
    expect(middle.position[0]).toBeCloseTo(5);
    expect(middle.fov).toBeCloseTo(50);
    expect(shotCameraAt(resolved.shots[1], 3)).toBeNull();
  });
});

describe('audio mix', () => {
  const duck = { gain: 0.25, attack: 0.2, release: 0.5 };

  it('merges spans that are close together', () => {
    expect(mergeSpans([[3, 4], [0, 1], [1.5, 2]], 0.6)).toEqual([[0, 2], [3, 4]]);
    expect(mergeSpans([[0, 1], [3, 4]], 0)).toEqual([[0, 1], [3, 4]]);
  });

  it('ducks music under the voice with attack before and release after', () => {
    const voice = [[2, 4]] as const;
    expect(duckGainAt(0, voice, duck)).toBe(1);
    expect(duckGainAt(1.9, voice, duck)).toBeCloseTo(0.625);
    expect(duckGainAt(2, voice, duck)).toBe(0.25);
    expect(duckGainAt(3, voice, duck)).toBe(0.25);
    expect(duckGainAt(4.25, voice, duck)).toBeCloseTo(0.625);
    expect(duckGainAt(5, voice, duck)).toBe(1);
    // Two sentences 0.5 s apart do not let the music come up in between.
    expect(duckGainAt(4.25, [[2, 4], [4.5, 6]], duck)).toBe(0.25);
  });

  it('interpolates envelopes and combines volume, fades and ducking', () => {
    expect(envelopeAt([{ t: 1, gain: 0 }, { t: 3, gain: 1 }], 2)).toBe(0.5);
    expect(envelopeAt([{ t: 1, gain: 0.2 }], 0)).toBe(0.2);
    const music = { id: 'm', kind: 'music' as const, path: 'm.mp3', at: 0, start: 0, offset: 0, volume: 0.8, fadeIn: 1, fadeOut: 0, loop: true };
    expect(clipGainAt(music, 0.5, 10, [[5, 6]], duck)).toBeCloseTo(0.4);
    expect(clipGainAt(music, 5.5, 10, [[5, 6]], duck)).toBeCloseTo(0.2);
    expect(clipGainAt({ ...music, duck: false }, 5.5, 10, [[5, 6]], duck)).toBeCloseTo(0.8);
  });

  it('plans the mix: format effects and music, ducking under the sentences', () => {
    const format = { ...defaultSeriesFormat(), music: { path: 'theme.mp3', volume: 0.5 }, effects: [{ name: 'Krach', path: 'krach.wav', volume: 0.5 }], duck };
    const episode = episodeWith({
      audio: [
        { id: 'v', kind: 'voice', path: 'voice.wav', at: 0, offset: 0, volume: 1, fadeIn: 0, fadeOut: 0, loop: false },
        { id: 'e', kind: 'effect', effect: 'krach', at: 'satz:3', offset: 0, volume: 2, fadeIn: 0, fadeOut: 0, loop: false },
      ],
    });
    const plan = mixPlan(episode, resolveEpisode(episode, format), format);
    expect(plan.clips.map((c) => [c.id, c.path, c.start])).toEqual([['v', 'voice.wav', 0], ['e', 'krach.wav', 5], ['format-music', 'theme.mp3', 0]]);
    const music = plan.clips[2];
    // At 3 s the voice speaks (sentence 2): music at 0.5 x 0.25.
    expect(music.gain[3 * music.curveRate]).toBeCloseTo(0.125);
    expect(plan.clips[1].gain[0]).toBe(1);
    const missing = episodeWith({ audio: [{ id: 'x', kind: 'effect', effect: 'fehlt', at: 0, offset: 0, volume: 1, fadeIn: 0, fadeOut: 0, loop: false }] });
    expect(() => mixPlan(missing, resolveEpisode(missing), format)).toThrow(/not in the series format's effect library/);
  });
});

describe('overlays', () => {
  it('projects world points like a perspective camera', () => {
    const camera = { position: [0, 0, 10] as [number, number, number], target: [0, 0, 0] as [number, number, number], fov: 90 };
    const centre = projectPoint(camera, [0, 0, 0], 1080, 1920);
    expect(centre).toMatchObject({ x: 540, y: 960, depth: 10, visible: true });
    // tan(45°) = 1: a point 10 m up at 10 m depth sits on the top edge.
    expect(projectPoint(camera, [0, 10, 0], 1080, 1920).y).toBeCloseTo(0);
    expect(projectPoint(camera, [0, 5, 0], 1080, 1920).y).toBeCloseTo(480);
    // Horizontally the aspect ratio (9:16) narrows the view.
    expect(projectPoint(camera, [10 * (1080 / 1920), 0, 0], 1080, 1920).x).toBeCloseTo(1080);
    expect(projectPoint(camera, [0, 0, 20], 1080, 1920).visible).toBe(false);
  });

  it('draws a name tag at the projected object, subtitles with the spoken word highlighted, colour rules', () => {
    const episode = episodeWith({
      overlays: [
        { id: 'n', kind: 'nametag', from: 0, to: 10, text: 'Detlef', object: 'Detlef', offset: [0, 0, 0] },
        { id: 's', kind: 'subtitles', from: 0, to: 'ende', mode: 'words', style: { rules: [{ match: 'Detlef', color: '#ff0000' }] } },
      ],
    });
    const scene = {
      objects: { d: { id: 'd', name: 'Detlef', visible: true, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, mesh: { positions: [], faces: [] }, modifiers: [], smooth: false, groupId: null, materialId: null } },
      order: ['d'],
      groups: {},
      groupOrder: [],
      materials: {},
      textures: {},
      selection: [],
      activeId: null,
      edit: null,
    } as const;
    const items = overlayItems(episode, resolveEpisode(episode), null, {
      t: 0.9,
      width: 1080,
      height: 1920,
      camera: { position: [0, 0, 10], target: [0, 0, 0], fov: 60 },
      scene: scene as never,
    });
    const tag = items.find((i) => i.type === 'circle')!;
    expect(tag).toMatchObject({ x: 540, y: 960 });
    const subtitle = items.filter((i) => i.type === 'text').at(-1)!;
    if (subtitle.type !== 'text') throw new Error('expected text');
    const words = subtitle.runs.filter((r) => r.text.trim() !== '');
    expect(words.map((r) => r.text)).toEqual(['Das', 'ist', 'Detlef.']);
    // "ist" is being spoken at 0.9 s; "Detlef." is coloured by the rule.
    expect(words[1].color).toBe('#ffd400');
    expect(words[2].color).toBe('#ff0000');
    expect(ruleColor('detlef!', { rules: [{ match: 'Detlef', color: '#123456' }] })).toBe('#123456');
    expect(ruleColor('Bäume', { rules: [{ match: '/^bäu/', color: '#00ff00' }] })).toBe('#00ff00');
  });

  it('adds the format intro as a full-frame title card', () => {
    const format = { ...defaultSeriesFormat(), intro: { text: 'Typisch Detlef', seconds: 1, background: '#202020ff' } };
    const items = overlayItems(episodeWith({}), resolveEpisode(episodeWith({}), format), format, { t: 0.5, width: 1080, height: 1920, camera: null, scene: null });
    expect(items[0]).toMatchObject({ type: 'rect', w: 1080, h: 1920, color: '#202020ff' });
  });
});

describe('storyboard', () => {
  it('samples every sentence at its middle', () => {
    expect(storyboardSamples(timing)).toEqual([
      { sentence: 1, t: 1.25, text: 'Das ist Detlef.' },
      { sentence: 2, t: 3.25, text: 'Er misst nach.' },
      { sentence: 3, t: 6, text: 'Der Baum fällt.' },
    ]);
  });

  it('keeps approvals of unchanged sentences when the plan changes', () => {
    const episode = episodeWith({});
    const before = { episode, frames: syncFrames(null, episode).map((f) => ({ ...f, approved: true, image: 'png' })), status: 'approved' as const };
    expect(storyboardApproved(before.frames)).toBe(true);
    const changed = { ...episode, timing: { ...timing, sentences: [timing.sentences[0], { ...timing.sentences[1], text: 'Er misst neu nach.' }, timing.sentences[2]] } };
    const frames = syncFrames(before, changed);
    expect(frames.map((f) => f.approved)).toEqual([true, false, true]);
    expect(frames[1].image).toBeUndefined();
  });
});

describe('figures', () => {
  const rig = (pose = {}) => ({
    id: 'f',
    name: 'Detlef',
    groupId: 'g',
    origin: [0, 0, 0] as [number, number, number],
    heading: 0,
    scale: 1,
    parts: { hand_l: { objectId: 'h', joint: 'hand_l', center: [0.2, 0.83, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number], slot: 'skin' } },
    pose,
    expression: 'neutral',
    outfit: 'alltag',
    props: {},
  });

  it('moves rigid parts along the joint chain', () => {
    expect(figureTransforms(rig()).hand_l.position).toEqual([0.2, 0.83, 0]);
    // The left arm lifted sideways by 90°: the hand points out along +X at shoulder height.
    const lifted = figureTransforms(rig({ shoulder_l: [0, 0, 90] })).hand_l;
    expect(lifted.position[0]).toBeCloseTo(0.2 + (1.42 - 0.83));
    expect(lifted.position[1]).toBeCloseTo(1.42);
    expect(lifted.rotation).toEqual([0, 0, 90]);
    // Turned and moved as a whole.
    const turned = figureTransforms({ ...rig(), origin: [5, 0, 0], heading: 180 }).hand_l.position;
    expect(turned[0]).toBeCloseTo(4.8);
  });

  it('blends poses joint by joint and has a pose library on known joints', () => {
    expect(blendPose({ hip_l: [-20, 0, 0] }, { knee_l: [40, 0, 0] }, 0.5)).toEqual({ hip_l: [-10, 0, 0], knee_l: [20, 0, 0] });
    for (const pose of Object.values(POSES)) for (const joint of Object.keys(pose)) expect(JOINTS[joint]).toBeDefined();
  });

  it('figure_create builds the parts and figure_set_pose writes keys of every part', async () => {
    const t = testApp();
    const created = await t.run('figure.create', { name: 'Detlef', position: [2, 0, 0], outfit: 'post' });
    expect(Object.keys(created.parts)).toHaveLength(22);
    const state = t.state();
    expect(state.groups[created.groupId].name).toBe('Detlef');
    expect(state.objects[created.parts.head].transform.position).toEqual([2, 1.64, 0]);
    expect(Object.values(state.materials).find((m) => m.name === 'Detlef shirt')?.baseColor).toBe('#f2c500');

    await t.run('figure.set_pose', { figure: 'Detlef', pose: 'jubeln', at: 0 });
    await t.run('figure.set_pose', { figure: 'Detlef', pose: 'winken', at: 30, blend: 0.5 });
    const animation = t.state().animation!;
    const track = animation.tracks[created.parts.hand_r];
    expect(track.position!.map((k) => k.frame)).toEqual([0, 30]);
    expect(track.rotation![1].interpolation).toBe('smooth');
    expect(animation.frameCount).toBeGreaterThanOrEqual(31);
    // Joint angles of a half blend.
    expect(t.state().figures![created.id].pose.shoulder_r).toEqual([0, 0, -127.5]);

    await t.run('figure.attach_prop', { figure: 'Detlef', prop: 'Kettensäge' });
    expect(Object.keys(t.state().figures![created.id].parts).filter((n) => n.startsWith('prop:hand_r'))).toHaveLength(2);
    await t.run('figure.attach_prop', { figure: 'Detlef', prop: 'tasse' });
    expect(Object.values(t.state().objects).filter((o) => o.name.includes('kettensaege'))).toHaveLength(0);
    await t.run('figure.set_expression', { figure: 'Detlef', expression: 'überrascht' });
    expect(t.state().objects[created.parts.mouth].transform.scale[1]).toBeCloseTo(2.6);
    await expect(t.run('figure.set_pose', { figure: 'Detlef', pose: 'tanzen' })).rejects.toThrow(/Unknown pose/);
  });
});

describe('asset generator', () => {
  it('clamps parameters and refuses unknown ones', () => {
    expect(generatorValues('einfamilienhaus', { floors: 9, width: 3 }).values).toMatchObject({ floors: 3, width: 4 });
    expect(() => generatorValues('auto', { wings: 2 })).toThrow(/no parameter "wings"/);
    expect(() => generatorValues('auto', { body: 'red' })).toThrow(/#rrggbb/);
  });

  it('builds closed, outward-facing roof prisms', () => {
    const roof = gableRoof(8, 10, 45, 0);
    expect(roof.faces).toHaveLength(5);
    // The ridge is half the width high at 45°.
    expect(Math.max(...roof.positions.filter((_, i) => i % 3 === 1))).toBeCloseTo(4);
  });

  it('generates every kind as one group of objects with materials', () => {
    for (const kind of generatorKinds) {
      const scene = generateAsset(kind);
      expect(scene.groups).toHaveLength(1);
      expect(scene.objects.length).toBeGreaterThan(3);
      expect(scene.materials.length).toBe(GENERATORS[kind].colors.length);
      for (const object of scene.objects) expect(object.mesh.faces.length).toBeGreaterThan(0);
    }
    // More floors, more windows.
    const one = generateAsset('mehrfamilienhaus', { floors: 2 }).objects.length;
    const five = generateAsset('mehrfamilienhaus', { floors: 5 }).objects.length;
    expect(five).toBeGreaterThan(one);
  });

  it('asset_generate adds the model as a group at the position', async () => {
    const t = testApp();
    const out = await t.run('asset.generate', { kind: 'kirche', params: { towerHeight: 30 }, position: [10, 0, 0], name: 'St. Paragraf' });
    expect(t.state().groups[out.groupId].name).toBe('St. Paragraf');
    expect(out.bounds.max[1]).toBeGreaterThanOrEqual(30);
    expect(out.bounds.min[0]).toBeGreaterThan(0);
  });
});

describe('studio documents', () => {
  it('episode commands build an episode that survives saving', async () => {
    const t = testApp();
    const created = await t.run('episode.new', { name: 'Folge 1' });
    expect(created.format).toBe('episode');
    await t.run('episode.import_timing', { timing });
    await t.run('episode.set_shots', { shots: [{ scene: 'stadt.tessel', from: 0, to: 'satz:2' }, { id: 'karte', scene: 'karte.tessel', from: 'satz:2', to: 'ende' }] });
    const label = await t.run('episode.add_overlay', { kind: 'label', from: 'satz:3', to: 'satz:3.end', text: 'Paragraf 910' });
    await t.run('episode.add_audio', { kind: 'music', path: 'theme.mp3', at: 0, loop: true, volume: 0.4 });
    await t.run('episode.comment', { at: 'satz:2', text: 'Schnitt zu früh?' });
    await t.run('episode.set_status', { status: 'approved', note: 'ok' });
    await t.run('episode.update_item', { id: label.id, changes: { text: 'Paragraf 911' } });
    const resolved = await t.run('episode.resolve');
    expect(resolved.duration).toBe(7);
    expect(resolved.shots.map((s: { start: number; end: number }) => [s.start, s.end])).toEqual([[0, 2.5], [2.5, 7]]);
    expect(resolved.overlays[0]).toMatchObject({ text: 'Paragraf 911', start: 5, end: 7 });

    const saved = serializeProject(activeDoc(t.app()));
    const restored = parseProject(saved).state;
    expect(restored.format).toBe('episode');
    expect(restored.episode).toEqual(t.state().episode);
    expect(restored.episode!.approvals[0]).toMatchObject({ version: 1, status: 'approved', note: 'ok' });

    // Scene commands do not work in an episode; episode commands not elsewhere.
    await expect(t.run('scene.add_primitive', { type: 'cube' })).rejects.toThrow(/not available in Episode documents/);
    await expect(t.run('episode.import_timing', { json: 'x', path: 'y' })).rejects.toThrow(/exactly one way/);
  });

  it('series formats keep their styles; storyboards turn into episodes once approved', async () => {
    const t = testApp();
    await t.run('format.new', { name: 'Typisch Detlef' });
    await t.run('format.set_style', { kind: 'label', style: { background: '#0000ffff', size: 70 } });
    await t.run('format.set', { intro: { text: 'Typisch Detlef', seconds: 1.5, background: '#000000ff' }, languageRules: 'Zuschauer siezen' });
    const restored = parseProject(serializeProject(activeDoc(t.app()))).state.series!;
    expect(restored.styles.label).toMatchObject({ background: '#0000ffff', size: 70, uppercase: true });
    expect(restored.languageRules).toBe('Zuschauer siezen');

    const episode = await t.run('episode.new', { name: 'Folge' });
    await t.run('episode.import_timing', { timing });
    await t.run('storyboard.new', { fromEpisode: episode.id, name: 'Folge Storyboard' });
    expect(t.state().storyboard!.frames).toHaveLength(3);
    await t.run('storyboard.comment', { sentence: 2, text: 'Totale statt Nahaufnahme' });
    await expect(t.run('storyboard.to_episode')).rejects.toThrow(/not approved yet/);
    expect((await t.run('storyboard.approve', {})).status).toBe('approved');
    const out = await t.run('storyboard.to_episode');
    expect(out.name).toBe('Folge Episode');
    expect(t.state().episode!.comments[0]).toMatchObject({ at: 'satz:2', text: 'Totale statt Nahaufnahme' });
  });

  it('reads old episodes leniently and gives items ids', () => {
    const episode = readEpisode({ shots: [{ scene: 'a', from: 0, to: 1 }] });
    expect(episode.shots[0].id).toMatch(/\w+/);
    expect(episode.width).toBe(1080);
    expect(episode.status).toBe('draft');
  });
});
