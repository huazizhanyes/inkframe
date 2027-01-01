// npm run build && node test/studio-thumbnails-smoke.cjs
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Resvg } = require('@resvg/resvg-js');
const { _electron } = require('playwright');

async function main() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-thumbnails-'));
  const gallery = path.join(home, 'image-studio');
  const id = randomUUID();
  const work = { id, chatId: id, status: 'done', ext: 'png', width: 768, height: 384, created: Date.now(),
    prompt: '透明通道测试', source: [{ id, input: true }, { id, input: true, index: 1 }] };
  const png = new Resvg('<svg width="768" height="384" xmlns="http://www.w3.org/2000/svg">' +
    '<rect x="256" width="256" height="384" fill="red" fill-opacity=".5"/>' +
    '<rect x="512" width="256" height="384" fill="blue"/></svg>').render().asPng();
  const data = png.toString('base64');
  let app;
  try {
    await fs.mkdir(gallery);
    await fs.writeFile(path.join(gallery, 'gallery.json'), JSON.stringify([work]));
    app = await _electron.launch({ args: [path.resolve(__dirname, '..'), '--user-data-dir=' + home] });
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    await page.locator('.project').first().waitFor();
    const jpeg = await app.evaluate(({ nativeImage }, bytes) =>
      nativeImage.createFromBuffer(Buffer.from(bytes, 'base64')).toJPEG(84).toString('base64'), data);
    const file = suffix => path.join(gallery, id + suffix);
    for (const suffix of ['', '.input', '.input-1']) {
      await fs.writeFile(file(suffix || '.png'), png);
      await fs.writeFile(file(suffix + '.thumb.jpg'), Buffer.from(jpeg, 'base64'));
    }
    const db = new DatabaseSync(path.join(gallery, 'studio.sqlite'));
    try {
      db.exec('CREATE TABLE people (id TEXT PRIMARY KEY, name TEXT, description TEXT, photo BLOB, mime TEXT, thumb TEXT)');
      db.prepare('INSERT INTO people VALUES (?,?,?,?,?,?)').run(id, '人物', '', png, 'image/png', 'data:image/jpeg;base64,' + jpeg);
    } finally { db.close(); }

    const verify = async (src, limit = 512) => {
      assert.match(src, /^data:image\/png;base64,/);
      const samples = await page.evaluate(async url => {
        const img = new Image();
        img.src = url;
        await img.decode();
        const ctx = new OffscreenCanvas(img.width, img.height).getContext('2d');
        ctx.drawImage(img, 0, 0);
        return [img.width, img.height, ...[1, 3, 5].map(x => ctx.getImageData(img.width * x / 6, 20, 1, 1).data[3])];
      }, src);
      assert.deepEqual(samples, [limit, limit / 2, 0, 128, 255]);
    };
    const view = options => page.evaluate(o => window.workbench['image-view']({ thumb: true, ...o }), options);
    const button = name => page.getByRole('button', { name, exact: true });
    await button('生图').click();
    await verify(await page.locator('.chat-picture img').getAttribute('src'));
    for (let i = 0; i < 2; i++) await verify(await page.locator('.chat-sent-reference img').nth(i).getAttribute('src'));
    await button('素材库').click();
    await verify(await page.locator('.asset-open[title="透明通道测试"] img').getAttribute('src'));
    assert.deepEqual(await fs.readFile(file('.png')), png);
    assert.deepEqual(await fs.readFile(file('.input-1')), png);
    assert.equal(await view({ id, thumb: false }), 'data:image/png;base64,' + data);

    const people = await page.evaluate(bytes => window.workbench['studio-person']({ op: 'save', name: '新人物', data: bytes }), data);
    assert.equal(people.length, 2);
    for (const person of people) await verify(person.thumb, 128);
    const upload = reference => page.evaluate(reference => window.workbench['image-generate']({
      mode: 'upscale', scale: 2, reference, prompt: '本地放大',
    }), reference);
    const scaled = await upload(data);
    await verify(await view({ id: scaled.id }));
    await verify(await view({ id: scaled.id, input: true }));
    const opaque = await upload(jpeg);
    assert.match(await view({ id: opaque.id }), /^data:image\/jpeg;base64,/);

    // A repaired preview survives loss of the original. An unrepaired item
    // without an original still displays its previous thumbnail.
    await fs.rm(file('.png'));
    await verify(await view({ id }));
    await fs.rm(file('.input'));
    await fs.rm(file('.input.thumb-v2'));
    assert.equal(await view({ id, input: true }), 'data:image/jpeg;base64,' + jpeg);
    console.log('Verified image studio and library alpha, legacy previews, multi-reference uploads, local output and people.');
  } finally {
    await app?.close();
    await fs.rm(home, { recursive: true, force: true, maxRetries: 3 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
