import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { I18nService } from '../../core/i18n/i18n.service';
import { AQ_DESIGN_IMAGE_NORMALIZER, AqDesignImagePicker } from './aq-design-image-picker';
import { boundedAqDesignImageHeader } from './aq-design-image-header';
import { aqDesignImageHash } from './aq-draft-header';

const normalizeImage = vi.fn<(file: File) => Promise<string>>();

const collection = '/api/v1/core/survey-targets/target/design-image-candidates/file/versions/';
const mime = 'image/png';
const png = new Uint8Array(33);
png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
new DataView(png.buffer).setUint32(16, 32);
new DataView(png.buffer).setUint32(20, 32);
const source = new Blob([png], { type: mime });
const normalized = 'data:image/png;base64,iVBORw0KGgo=';
const file = { fileObjectId: 'file', workspaceId: 'workspace', originalFileName: '[redacted:file]', contentType: mime, createdAt: '2026-12-06T00:12:00Z', sizeBytes: source.size };
const version = (versionId: string, versionNumber: number) => ({
  versionId, versionNumber, fileName: '[redacted:file]', contentType: mime, sizeBytes: source.size, createdAt: '2026-12-06T00:12:00Z',
});

function render(workspace = false) {
  TestBed.configureTestingModule({ providers: [
    provideHttpClient(), provideHttpClientTesting(),
    { provide: AQ_DESIGN_IMAGE_NORMALIZER, useValue: normalizeImage },
    { provide: I18nService, useValue: { locale: signal('en'), localeTag: () => 'en-US' } },
  ] });
  const fixture = TestBed.createComponent(AqDesignImagePicker);
  if (workspace) {
    fixture.componentRef.setInput('workspaceId', 'workspace');
    fixture.componentRef.setInput('formId', 'survey');
  } else {
    fixture.componentRef.setInput('projectId', 'project');
    fixture.componentRef.setInput('targetId', 'target');
  }
  fixture.detectChanges();
  const http = TestBed.inject(HttpTestingController);
  const root = fixture.nativeElement as HTMLElement;
  const toggle = (open: boolean) => {
    const details = root.querySelector('details')!;
    details.open = open;
    details.dispatchEvent(new Event('toggle'));
    fixture.detectChanges();
  };
  const select = (index: number, value: string) => {
    const control = root.querySelectorAll('select')[index];
    control.value = value;
    control.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  };
  const open = () => {
    http.expectNone('/api/projects/project');
    toggle(true);
    http.expectOne('/api/projects/project').flush({ id: 'project', workspaceId: 'workspace' });
    const request = http.expectOne(request => request.url === '/api/files');
    expect(request.request.params.get('workspaceId')).toBe('workspace');
    request.flush({ items: [file, { ...file, fileObjectId: 'foreign', workspaceId: 'other' }], page: 1, pageSize: 20, totalCount: 21 });
    fixture.detectChanges();
    expect(root.querySelector('option[value="foreign"]')).toBeNull();
    [...root.querySelectorAll('button')].find(button => button.textContent?.includes('Load more files'))!.click();
    http.expectOne('/api/projects/project').flush({ id: 'project', workspaceId: 'workspace' });
    const second = http.expectOne(request => request.url === '/api/files' && request.params.get('page') === '2');
    expect(second.request.params.get('workspaceId')).toBe('workspace');
    second.flush({ items: [{ ...file, fileObjectId: 'paged' }], page: 2, pageSize: 20, totalCount: 21 });
    fixture.detectChanges();
    expect(root.querySelector('option[value="file"]')?.textContent).toContain('Image 1');
    expect(root.querySelector('option[value="paged"]')?.textContent).toContain('Image 2');
    expect(root.querySelector('option[value="paged"]')?.textContent).toContain('33 byte');
    expect(root.querySelector('option[value="paged"]')?.textContent).toContain('2026');
    expect(root.textContent).not.toContain('[redacted:file]');
    select(0, 'file');
    http.expectOne('/api/files/file/activity').flush({ fileObjectId: 'file',
      items: [{ version: version('current', 2) }, { version: version('older', 1) }] });
    fixture.detectChanges();
    expect(root.querySelector('option[value="older"]')?.textContent).toContain('Version 1');
    expect(root.textContent).not.toContain('[redacted:file]');
  };
  return { fixture, http, root, toggle, select, open };
}

beforeEach(() => { normalizeImage.mockReset(); });

it('selects an authorized Workspace version with its exact digest, crop and alternative text', async () => {
  normalizeImage.mockResolvedValue(normalized);
  const { fixture, http, root, select, toggle } = render(true);
  const selected = vi.fn();
  fixture.componentInstance.headerSelected.subscribe(selected);
  toggle(true);
  const listing = http.expectOne(request => request.url === '/api/files');
  expect(listing.request.params.get('workspaceId')).toBe('workspace');
  listing.flush({ items: [file], page: 1, pageSize: 20, totalCount: 1 });
  fixture.detectChanges();
  select(0, 'file');
  http.expectOne('/api/files/file/activity').flush({ fileObjectId: 'file', items: [{ version: version('older', 1) }] });
  fixture.detectChanges();
  select(1, 'older');
  http.expectOne('/api/v1/core/forms/survey/design-image-candidates/file/versions/older').flush(source);
  await vi.waitFor(() => {
    fixture.detectChanges();
    expect(root.querySelector('img')?.getAttribute('src')).toBe(normalized);
  });
  const apply = [...root.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Use this image in the draft')!;
  expect(apply.disabled).toBe(true);
  const top = root.querySelector<HTMLInputElement>('input[type=number]')!;
  top.value = '20';
  top.dispatchEvent(new Event('input'));
  const description = root.querySelector<HTMLInputElement>('input[type=text]')!;
  description.value = 'Workspace crest';
  description.dispatchEvent(new Event('input'));
  fixture.detectChanges();
  apply.click();
  expect(document.activeElement).toBe(root.querySelector('summary'));
  expect(selected).toHaveBeenCalledExactlyOnceWith({
    contentSha256: await aqDesignImageHash(await source.arrayBuffer()),
    selection: { fileObjectId: 'file', versionId: 'older', isDecorative: false, alternativeText: 'Workspace crest',
      crop: { left: 0, top: .2, width: 1, height: .8 }, placement: 'center' },
  });
  http.verify();
});

it('uploads a bounded image to Workspace Files and still requires a successful protected version read', async () => {
  const { fixture, http, root, select, toggle } = render(true);
  const selected = vi.fn();
  fixture.componentInstance.headerSelected.subscribe(selected);
  toggle(true);
  http.expectOne(request => request.url === '/api/files' && request.method === 'GET')
    .flush({ items: [], page: 1, pageSize: 20, totalCount: 0 });
  fixture.detectChanges();
  const input = root.querySelector<HTMLInputElement>('input[type=file]')!;
  const upload = (candidate: File) => {
    Object.defineProperty(input, 'files', { configurable: true, value: [candidate] });
    input.dispatchEvent(new Event('change'));
  };
  upload(new File(['invalid PNG'], 'invalid.png', { type: mime }));
  await vi.waitFor(() => {
    fixture.detectChanges();
    expect(root.textContent).toContain('Choose a valid PNG or JPEG');
  });
  http.expectNone(request => request.method === 'POST');

  const selectedFile = new File([source], 'header.png', { type: mime });
  upload(selectedFile);
  await vi.waitFor(() => {
    fixture.detectChanges();
    expect(root.textContent).toContain('Uploading to Workspace Files');
  });
  const post = await vi.waitFor(() => http.expectOne({ method: 'POST', url: '/api/files' }));
  const data: FormData = post.request.body;
  expect(data.get('OwnerType')).toBe('Workspace');
  expect(data.get('OwnerId')).toBe('workspace');
  expect(data.get('File')).toMatchObject({ name: 'header.png', size: source.size, type: mime });
  post.flush({ fileObjectId: 'uploaded', ownerId: 'workspace', originalFileName: '[redacted:file]',
    contentType: mime, fileSize: source.size, createdAt: file.createdAt });
  http.expectOne('/api/files/uploaded/activity').flush({ fileObjectId: 'uploaded', items: [{ version: version('initial', 1) }] });
  fixture.detectChanges();
  expect(root.textContent).toContain('Image uploaded to Files');
  expect(root.querySelector('img')).toBeNull();
  select(1, 'initial');
  http.expectOne('/api/v1/core/forms/survey/design-image-candidates/uploaded/versions/initial')
    .flush(new Blob(), { status: 404, statusText: 'Not Found' });
  fixture.detectChanges();
  expect(root.textContent).toContain('The image could not be loaded for review.');
  expect(normalizeImage).not.toHaveBeenCalled();
  expect(selected).not.toHaveBeenCalled();
  http.verify();
});

it('normalizes the selected exact version and clears the preview on a concealed denial', async () => {
  normalizeImage.mockResolvedValue(normalized);
  const { fixture, http, root, select, open } = render();
  open();
  select(1, 'older');
  const bytes = http.expectOne(collection + 'older');
  expect(bytes.request.method).toBe('GET');
  expect(bytes.request.responseType).toBe('blob');
  bytes.flush(source);
  await vi.waitFor(() => expect(normalizeImage).toHaveBeenCalled());
  await fixture.whenStable();
  fixture.detectChanges();
  expect(normalizeImage).toHaveBeenCalledWith(expect.objectContaining({ type: mime }));
  expect(root.querySelector('img')?.getAttribute('src')).toBe(normalized);

  select(1, 'current');
  http.expectOne(collection + 'current').flush(new Blob(), { status: 404, statusText: 'Not Found' });
  fixture.detectChanges();
  expect(root.querySelector('img')).toBeNull();
  expect(root.textContent).toContain('The image could not be loaded for review.');
  expect(normalizeImage).toHaveBeenCalledTimes(1);
  http.verify();
});

it('previews bounded crop, placement and accessible text without saving, then discards them', async () => {
  normalizeImage.mockResolvedValue(normalized);
  const { fixture, http, root, select, open } = render();
  open();
  select(1, 'older');
  http.expectOne(collection + 'older').flush(source);
  await vi.waitFor(() => expect(normalizeImage).toHaveBeenCalled());
  await fixture.whenStable();
  fixture.detectChanges();

  const fill = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const [top, right, , left] = root.querySelectorAll<HTMLInputElement>('input[type=number]');
  const description = root.querySelector<HTMLInputElement>('input[type=text]')!;
  const describedBy = (input: HTMLInputElement) => {
    const id = input.getAttribute('aria-describedby');
    return id ? root.querySelector('#' + id)?.textContent : undefined;
  };
  expect(describedBy(description)).toBe('Describe the image for assistive technology.');
  fill(top, '10');
  fill(left, '25');
  select(2, 'end');
  fill(description, 'Synthetic header art');
  expect(description.hasAttribute('aria-describedby')).toBe(false);
  const image = () => root.querySelector('img');
  expect(image()?.style.clipPath).toBe('inset(10% 0% 0% 25%)');
  expect(image()?.parentElement?.style.justifyContent).toBe('end');
  expect(image()?.alt).toBe('Synthetic header art');

  root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
  fixture.detectChanges();
  expect(image()?.alt).toBe('');
  fill(right, '75');
  expect(image()).toBeNull();
  expect(right.getAttribute('aria-invalid')).toBe('true');
  expect(left.getAttribute('aria-invalid')).toBe('true');
  expect(top.hasAttribute('aria-invalid')).toBe(false);
  expect(describedBy(right)).toContain('leave some of the image visible');
  expect(describedBy(left)).toBe(describedBy(right));
  fill(right, '20');
  expect(image()).not.toBeNull();
  expect(right.hasAttribute('aria-invalid')).toBe(false);
  expect(right.hasAttribute('aria-describedby')).toBe(false);

  select(1, 'current');
  expect(image()).toBeNull();
  http.expectOne(collection + 'current').flush(source);
  await vi.waitFor(() => expect(normalizeImage).toHaveBeenCalledTimes(2));
  await fixture.whenStable();
  fixture.detectChanges();
  expect(image()?.alt).toBe('Selected image preview');
  expect(image()?.style.clipPath).toMatch(/^inset\(0%(?: 0%){0,3}\)$/);
  expect(image()?.parentElement?.style.justifyContent).toBe('center');
  expect(root.querySelectorAll('select')[2]?.value).toBe('center');

  fixture.componentRef.setInput('targetId', 'other-target');
  fixture.detectChanges();
  expect(image()).toBeNull();
  http.expectOne('/api/projects/project').flush(null, { status: 404, statusText: 'Not Found' });
  fixture.detectChanges();
  expect(root.querySelector('input[type=number]')).toBeNull();
  expect(root.textContent).not.toContain('Synthetic header art');
  http.verify();
});

it('drops a normalization result after closing the parent preview', async () => {
  let complete!: (value: string) => void;
  normalizeImage.mockImplementation(() => new Promise(resolve => complete = resolve));
  const { fixture, http, root, toggle, select, open } = render();
  open();
  select(1, 'older');
  http.expectOne(collection + 'older').flush(source);
  await vi.waitFor(() => expect(complete).toBeDefined());
  toggle(false);
  complete(normalized);
  await fixture.whenStable();
  fixture.detectChanges();
  expect(root.querySelector('img')).toBeNull();
  expect(root.querySelectorAll('select')).toHaveLength(0);
  http.verify();
});


it('rejects an oversized PNG signature before calling the browser decoder', async () => {
  const { fixture, http, root, select, open } = render();
  open();
  select(1, 'older');
  const oversized = png.slice();
  new DataView(oversized.buffer).setUint32(16, 4097);
  http.expectOne(collection + 'older').flush(new Blob([oversized], { type: mime }));
  await vi.waitFor(() => {
    fixture.detectChanges();
    expect(root.textContent).toContain('The image could not be loaded for review.');
  });
  expect(normalizeImage).not.toHaveBeenCalled();
  expect(root.querySelector('img')).toBeNull();
  http.verify();
});


it('checks a bounded JPEG frame and rejects an oversized or truncated frame', () => {
  const jpeg = Uint8Array.from([
    0xff, 0xd8, 0xff, 0xe0, 0, 2,
    0xff, 0xc2, 0, 11, 8, 0, 32, 0, 64, 1, 1, 0x11, 0,
    0xff, 0xda, 0, 8, 1, 1, 0, 0, 0, 0,
  ]);
  expect(boundedAqDesignImageHeader(jpeg.buffer, 'image/jpeg')).toBe(true);
  expect(boundedAqDesignImageHeader(jpeg.slice(0, 20).buffer, 'image/jpeg')).toBe(false);
  jpeg[13] = 0x11;
  expect(boundedAqDesignImageHeader(jpeg.buffer, 'image/jpeg')).toBe(false);
});
