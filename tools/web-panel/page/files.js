// The file of a message: it comes when a person asks for it, and stays open while its chat is, whatever changes around it.
import { ask } from './api.js';
import { button, h, paint } from './dom.js';
import { state, t } from './store.js';
import { clock, problemText, size, withoutTurns } from './words.js';

/** What the service takes to bring it, and then to give it on a slow line. */
const TIMEOUT_MS = 390_000;
const SPEEDS = [1, 1.5, 2];
const SOUNDS = ['voice', 'audio'];
const ENDINGS = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'audio/ogg': '.ogg',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'video/mp4': '.mp4',
};

/** By the id of the message. */
const boxes = new Map();

/** The element with the file of a message: always the same one, so that what plays goes on. */
export function fileBox(chatId, message) {
  if (!boxes.has(message.id)) boxes.set(message.id, new FileBox());
  const box = boxes.get(message.id);
  Object.assign(box, { chatId, message });
  box.paint();
  return box.element;
}

/** The one of a message that somebody deleted. */
export function closeFile(id) {
  boxes.get(id)?.close();
  boxes.delete(id);
}

/** What was open is private, and takes memory. */
export function closeFiles() {
  for (const box of boxes.values()) box.close();
  boxes.clear();
}

class FileBox {
  top = h('div', { class: 'file-name' });
  media = h('div', { class: 'media' });
  actions = h('div', { class: 'file-actions' });
  notes = h('div', { class: 'careful', role: 'status' });
  element = h('div', { class: 'file', tabindex: '-1' }, this.top, this.media, this.actions, this.notes);
  stop = new AbortController();
  step = 'closed'; // closed, loading or shown
  /** The code of what went wrong. With `noSound`, the browser does not know how to play it. */
  error = null;
  isSaved = false;
  speed = 1;
  url = null;

  get isSound() {
    return SOUNDS.includes(this.message.type);
  }

  close() {
    this.stop.abort();
    this.media.querySelector('audio')?.pause();
    if (this.url) URL.revokeObjectURL(this.url);
  }

  set(change) {
    Object.assign(this, change);
    this.paint();
  }

  // ---- what is seen

  paint() {
    const { file } = this.message;
    const sign = [state.language, this.message.type, file, this.step, this.error, this.isSaved, this.speed];
    paint(this.top, sign, () => this.name());
    paint(this.actions, sign, () => this.buttons());
    paint(this.notes, sign, () => this.words());
    const media = this.media.firstElementChild;
    if (media) media.setAttribute(media.tagName === 'IMG' ? 'alt' : 'aria-label', this.typeName());
  }

  typeName() {
    return t().type[this.message.type] ?? t().type.document;
  }

  name() {
    const { name, size: bytes, seconds } = this.message.file;
    if (this.step === 'shown' && !this.isSound) return null;
    return [name ? withoutTurns(name) : this.typeName(), seconds ? clock(seconds) : bytes && size(bytes)]
      .filter(Boolean)
      .join(' · ');
  }

  buttons() {
    const { type, id, file } = this.message;
    const texts = t().file;
    if (file.isTooLarge || ['fileGone', 'noFile', 'noMessage', 'fileBlocked', 'tooLarge'].includes(this.error))
      return null;
    // The button stays, so that the focus does too.
    if (this.step === 'loading')
      return button(`file-${id}`, t().loading, 'plain', () => {}, { 'aria-disabled': 'true' });
    const save = button(`file-${id}`, texts.download, 'plain', () => this.save());
    if (this.step === 'shown')
      return [
        this.isSound &&
          button(`speed-${id}`, `${this.speed.toLocaleString(state.language)}×`, 'plain', () => this.faster(), {
            'aria-label': texts.speed(`${this.speed.toLocaleString(state.language)}×`),
          }),
        save,
      ];
    if (!file.canShow || this.error === 'notWhatItSays' || this.error === 'noSound') return save;
    return button(`file-${id}`, this.isSound ? texts.listen : (texts[type] ?? texts.photo), 'plain', () => this.show());
  }

  words() {
    const texts = t().file;
    if (this.message.file.isTooLarge) return texts.problems.tooLarge;
    if (this.error === 'noSound') return texts.noSound;
    if (this.error) return problemText(this.error, texts.problems);
    return this.isSaved && !this.message.isMine && texts.careful;
  }

  // ---- what is done

  async get(as) {
    const { chatId, message, stop } = this;
    const res = await ask(`chats/${chatId}/files/${message.id}${as ? `?as=${as}` : ''}`, {
      signal: stop.signal,
      timeout: TIMEOUT_MS,
    });
    return res.blob().catch(() => {
      throw Object.assign(new Error('cut'), { code: stop.signal.aborted ? 'gone' : 'noNetwork' });
    });
  }

  /** Runs something that asks for the file, and says what went wrong. */
  async open(work) {
    if (this.step === 'loading') return;
    const hadFocus = this.element.contains(document.activeElement);
    this.set({ step: 'loading', error: null, isSaved: false });
    try {
      await work();
    } catch ({ code = 'failed' }) {
      if (code !== 'gone') this.set({ step: 'closed', error: code });
    }
    if (hadFocus && document.activeElement === document.body) this.element.focus({ preventScroll: true });
    this.keepInSight();
  }

  /** What opens is seen whole, unless the person went to read something else. */
  keepInSight() {
    const log = this.element.closest('.log')?.getBoundingClientRect();
    const { top, bottom } = this.element.getBoundingClientRect();
    if (log && top < log.bottom && bottom > log.top) this.element.scrollIntoView({ block: 'nearest' });
  }

  show() {
    return this.open(async () => {
      if (this.isSound) return this.play(await this.get());
      const image = h('img', { src: this.keep(await this.get()), alt: this.typeName() });
      await image.decode().catch(() => {
        throw Object.assign(new Error('image'), { code: 'notWhatItSays' });
      });
      this.media.replaceChildren(image);
      this.set({ step: 'shown' });
    });
  }

  /** Plays it as it is or, if the browser does not know how, in a format that they all know. */
  play(blob, isLast = false) {
    if (this.stop.signal.aborted) return;
    const audio = h('audio', { controls: true, src: this.keep(blob), 'aria-label': this.typeName() });
    audio.addEventListener(
      'error',
      () => {
        this.media.replaceChildren();
        if (isLast) return this.set({ step: 'closed', error: 'noSound' });
        void this.open(async () => this.play(await this.get('mp4'), true));
      },
      { once: true },
    );
    audio.playbackRate = audio.defaultPlaybackRate = this.speed;
    this.media.replaceChildren(audio);
    this.set({ step: 'shown' });
    // It can want another press, and its own button is there.
    audio.play().catch(() => {});
  }

  faster() {
    this.set({ speed: SPEEDS[(SPEEDS.indexOf(this.speed) + 1) % SPEEDS.length] });
    const audio = this.media.querySelector('audio');
    audio.playbackRate = audio.defaultPlaybackRate = this.speed;
  }

  keep(blob) {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = URL.createObjectURL(blob);
    return this.url;
  }

  async save() {
    const { step } = this;
    await this.open(async () => {
      const blob = await this.get('download');
      if (this.stop.signal.aborted) return;
      const { name } = this.message.file;
      const url = URL.createObjectURL(blob);
      h('a', {
        href: url,
        download: name ? withoutTurns(name) : `${this.typeName()}${ENDINGS[blob.type] ?? ''}`,
      }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      this.set({ step, isSaved: true });
    });
    if (step === 'shown') this.set({ step });
  }
}
