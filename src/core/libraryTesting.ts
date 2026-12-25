// Test helpers: an in-memory texture library, shared by the tests of the library commands.
import {
  LibraryMemory,
  linkLocation,
  parseMcmeta,
  parseTextureLocation,
  textureFilePath,
  type LibraryEntry,
  type LibrarySource,
  type ProjectConfig,
  type TextureLibraryService,
  type TextureLink,
} from './textureLibrary';

/** A PNG header (signature + IHDR) of the given size; `tag` makes images of the same size differ. */
export function png(width: number, height: number, tag = 0): string {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  bytes.set([8, 6, 0, 0, 0, tag & 255, 0, 0, 0], 24);
  return Buffer.from(bytes).toString('base64');
}

/** An in-memory library with one project source and the vanilla textures. `put` is a change from outside. */
export class FakeLibrary implements TextureLibraryService {
  files = new Map<string, { data: string; source: string }>();
  /** Replaced by a new one to start a session that has read nothing yet. */
  memory = new LibraryMemory();
  config_: ProjectConfig = { textures: { defaultNamespace: 'surf_textures', defaultFolder: 'block' } };
  moved: [string, string][] = [];
  /** What the .png.mcmeta of a location says. */
  animations = new Map<string, LibraryEntry['animation']>();
  /** Locations whose file cannot be read. */
  broken = new Set<string>();

  put(location: string, data: string, source = 'project:p') {
    this.files.set(linkLocation(parseTextureLocation(location)), { data, source });
  }
  private entry(location: string): LibraryEntry {
    const link = parseTextureLocation(location);
    const file = this.files.get(location)!;
    const vanilla = file.source === 'vanilla';
    return { location, ...link, source: file.source, sourceKind: vanilla ? 'vanilla' : 'project', file: textureFilePath(link), width: 16, height: 16, size: 1, modified: 1, animation: this.animations.get(location) ?? null, readOnly: vanilla };
  }
  async sources(): Promise<LibrarySource[]> {
    return [
      { id: 'project:p', kind: 'project' as const, name: 'P', readOnly: false, available: true },
      { id: 'vanilla', kind: 'vanilla' as const, name: 'Minecraft', readOnly: true, available: true },
    ];
  }
  async entries() {
    return [...this.files.keys()].map((l) => this.entry(l));
  }
  async read(link: TextureLink) {
    const location = linkLocation(link);
    if (this.broken.has(location)) throw new Error(`${location}: access denied`);
    const file = this.files.get(location);
    if (!file) return null;
    return { entry: this.entry(location), data: file.data };
  }
  async write(link: TextureLink, data: string, opts?: { source?: string; mcmeta?: string }) {
    const location = linkLocation(link);
    if (this.files.get(location)?.source === 'vanilla') throw new Error(`${location} is a read-only vanilla texture`);
    this.files.set(location, { data, source: opts?.source ?? 'project:p' });
    if (opts?.mcmeta !== undefined) this.animations.set(location, parseMcmeta(opts.mcmeta, 16, 64));
    return this.entry(location);
  }
  async move(from: TextureLink, to: TextureLink) {
    const file = this.files.get(linkLocation(from))!;
    this.files.delete(linkLocation(from));
    this.files.set(linkLocation(to), file);
    this.memory.move(linkLocation(from), linkLocation(to));
    this.moved.push([linkLocation(from), linkLocation(to)]);
    return { entry: this.entry(linkLocation(to)), rewritten: ['assets/surf_textures/models/block/x.json'] };
  }
  async reveal() {}
  async config() {
    return { project: 'project:p', config: this.config_ };
  }
  async setConfig(config: ProjectConfig) {
    this.config_ = config;
  }
  async addFolder(): Promise<never> {
    throw new Error('not used');
  }
  async removeFolder() {}
}
