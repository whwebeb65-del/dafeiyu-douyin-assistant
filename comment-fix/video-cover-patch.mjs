import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

// Keep regular fingerprints, historical records and the final pre-click watermark strict.
// Only the first comparison against an unfinished incoming card may ignore a newly
// loaded cover. The target used downstream must be the fully loaded current message.
const replacement = String.raw`function boundVideoCard(row) {
  const media = row?.media;
  return row?.kind === 'video' && row.sender === 'incoming' && row.direction === 'incoming'
    && row.identitySource === 'dom-message-id' && row.nativeServerMessageBound === true
    && row.latestEndVerified === true && row.pending !== true && row.failed !== true
    && !row.unsupported && !row.memberId && media?.type === 'shared-work'
    && media.understandingScope === 'card-cover-and-dom-metadata'
    && media.identityConflict === false && media.isPhotoGallery === false
    && ['rendered-message-item-id','dom-link-and-rendered-item-id'].includes(media.publicUrlSource)
    && typeof media.videoId === 'string' && /^[1-9]\d{0,63}$/.test(media.videoId)
    && media.url === 'https://www.douyin.com/video/' + media.videoId && Array.isArray(media.resources);
}

export function mapBacklogMessages(record, messages, now = Date.now()) {
  const exact = mapExactBacklog(record, messages);
  if (exact.ready || exact.reason !== 'qualification-evidence-unavailable') return exact;
  const proof = record?.recoveryEvidence;
  const elapsed = now - Date.parse(record?.at);
  // Bound recovery to the same five-minute window used for a pending snapshot.
  if (record?.phase !== 'unqualified' || !isOpenBacklogRecord(record) || record.legacyUncertain
      || record.autoAttempt || proof?.beforeDispatch !== true || proof.contact?.isGroup !== false
      || proof.qualificationSource !== nativeArrivalSource || proof.qualifiedIncoming?.length !== 1
      || record.incoming?.length !== 1 || !Number.isFinite(elapsed) || elapsed < 0 || elapsed > 300_000) return exact;
  const item = proof.qualifiedIncoming[0], original = item?.message, current = messages.at(-1);
  if (!boundVideoCard(original) || !boundVideoCard(current) || item.originalEligibleForReply !== false
      || original.id !== current.id || original.nativeCreatedAt !== current.nativeCreatedAt
      || original.media.videoId !== current.media.videoId || original.media.imageCount !== 0
      || original.media.resources.length !== 0 || current.media.imageCount !== 1
      || current.media.resources.length !== 1 || !/^media:[a-f0-9]{64}$/.test(current.media.resources[0]?.resourceRef)
      || proof.expectedContent?.at(-1)?.id !== current.id) return exact;
  const beforeCover = { ...current, media: { ...current.media, imageCount: 0, resources: [] } };
  if (messageFingerprint(beforeCover) !== item.fingerprint) return exact;
  const mapped = mapExactBacklog(record, [...messages.slice(0, -1), beforeCover]);
  if (!mapped.ready || !mapped.canSend || mapped.targets.length !== 1
      || mapped.targets[0].index !== messages.length - 1) return exact;
  return { ...mapped, targets: [{ ...mapped.targets[0], message: current,
    fingerprint: messageFingerprint(current), mapping: 'native-video-cover-loaded' }] };
}

function mapExactBacklog(record, messages) {`;

export function videoCoverPatch(seed, changes=new Map()) {
  const file=join(seed,'chat-message.mjs');
  const src=changes.get(file)??readFileSync(file,'utf8');
  assert.equal(createHash('sha256').update(src).digest('hex'),
    '43509c7ae883a80813ae82e59e8b91ebf45509819e9c7956a7b03153fbbc9eb1','Unrecognized chat-message version');
  const anchor='export function mapBacklogMessages(record, messages) {';
  assert.equal(src.split(anchor).length,2);
  changes.set(file,src.replace(anchor,()=>replacement));
  return changes;
}
