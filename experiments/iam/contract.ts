// Experiment only. Authentication supplies the subject and trusted context.
export type Subject = { kind: 'user' | 'service', id: string };
export interface Request {
  subject: Subject;
  tenant: string;
  resource: { kind: string, id: string, workspace?: string };
  action: string;
  context: Readonly<Record<string, string | boolean>>;
}
export interface Revision {
  policy: string | null;
  authority: string | null;
}
export type Decision = Revision & {
  evaluatedAtUtc: string;
  freshness: 'unknown' | 'at-least-requested' | 'stale';
  completeness: 'unsupported' | 'redacted' | 'none' | 'partial' | 'complete';
} & (
  | { outcome: 'allow', reason: 'authorized' }
  | { outcome: 'deny', failure: Exclude<Failure, 'dependency' | 'evaluation-unavailable'>, reason: 'unavailable-resource' | 'not-authorized' }
  | { outcome: 'indeterminate', reason: 'dependency' | 'cancelled' | 'stale' }
);
export type Path = 'direct' | 'inherited' | 'relationship' | 'conditional' | 'expired' | 'revoked';
export interface Policies {
  supports(action: string, resourceKind: string): boolean;
  current(tenant: string, signal: AbortSignal): Promise<Revision>;
  decide(request: Request, signal: AbortSignal): Promise<Decision>;
}
export interface AuthorizedPage<T> {
  // The adapter must apply the predicate before counting and slicing.
  list(request: Request, search: string, offset: number, limit: number, signal: AbortSignal):
    Promise<{ redactedItems: readonly T[], total: number, revision: Revision }>;
}
export interface Inspection {
  // Reauthorize the inspector and evaluate the target on the server in one call.
  inspect(inspector: Subject, target: Request, signal: AbortSignal):
    Promise<{ hidden: true } | { hidden: false, decision: Decision, disclosedPaths: readonly Path[] }>;
}

export type Failure = 'authentication-required' | 'membership-unavailable' |
  'forbidden' | 'hidden' | 'evaluation-unavailable' | 'dependency';
export type BusinessFailure = 'read-only' | 'invalid-transition' | 'invalid-request' |
  'concurrent-change' | 'validation';
export type Enforcement =
  | { kind: 'rejected', failure: Failure | BusinessFailure }
  | { kind: 'cancelled' }
  | { kind: 'committed', guarantee: 'checked-before-write' | 'serialized-with-authority' };
export interface Disclosure<T> {
  project(request: Request, signal: AbortSignal): Promise<{ hidden: true } | { hidden: false, safe: T }>;
}
