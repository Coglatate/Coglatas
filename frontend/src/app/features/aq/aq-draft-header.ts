import { aqSegment } from './aq-api';

export type AqHeaderPlacement = 'start' | 'center' | 'end';
export interface AqHeaderCrop { left: number; top: number; width: number; height: number }
export interface AqDraftHeaderSelection {
  fileObjectId: string;
  versionId: string;
  isDecorative: boolean;
  alternativeText: string;
  crop: AqHeaderCrop | null;
  placement: AqHeaderPlacement;
}
export interface AqDraftHeader { selection: AqDraftHeaderSelection; contentSha256: string }

export function aqDesignImageCandidatePath(owner: 'forms' | 'survey-targets', ownerId: string,
    fileObjectId: string, versionId: string): string {
  return '/api/v1/core/' + owner + '/' + aqSegment(ownerId) + '/design-image-candidates/' +
    aqSegment(fileObjectId) + '/versions/' + aqSegment(versionId);
}

export async function aqDesignImageHash(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function aqHeaderClip(crop: AqHeaderCrop | null): string | null {
  if (!crop) return null;
  const { left, top, width, height } = crop;
  const percent = (value: number) => Math.round(value * 10000) / 100 + '%';
  return `inset(${percent(top)} ${percent(1 - left - width)} ${percent(1 - top - height)} ${percent(left)})`;
}
