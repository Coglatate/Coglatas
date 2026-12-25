import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { EMPTY, catchError, distinctUntilChanged, merge, of, switchMap, take, timer } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AqApi, aqSegment, type SurveyField } from './aq-api';

type SaveState = 'idle' | 'editing' | 'saving';
interface Collaborator {
  userId: string;
  displayName: string;
  saveState: SaveState;
  questionKey: string | null;
}

const labels = {
  en: { heading: 'Collaborators', idle: 'Viewing the editor', editing: 'Editing', saving: 'Saving',
    question: 'Question', more: 'More collaborators are editing', unavailable: 'Collaborator activity is unavailable.' },
  ja: { heading: '共同編集者', idle: 'エディターを表示中', editing: '編集中', saving: '保存中',
    question: '設問', more: 'ほかの共同編集者も編集中です', unavailable: '共同編集者の状況を表示できません。' },
};

@Component({
  selector: 'app-aq-workspace-draft-presence',
  template: `
    <p class="roster-status" role="status">{{ roster() === null ? copy().unavailable : '' }}</p>
    @if (collaborators().length) {
      <section [attr.aria-label]="copy().heading">
        <h3>{{ copy().heading }}</h3>
        <ul>
          @for (collaborator of visible(); track collaborator.userId) {
            <li>
              <strong>{{ collaborator.displayName }}</strong>
              <span>{{ copy()[collaborator.saveState] }}</span>
              @if (collaborator.position) {
                <span>{{ copy().question }} {{ collaborator.position }}</span>
              }
            </li>
          }
        </ul>
        @if (collaborators().length > visible().length) { <p>{{ copy().more }}</p> }
      </section>
    }
  `,
  styles: `
    section { margin-block: .5rem; }
    h3, p { margin-block: .25rem; font-size: .875rem; }
    .roster-status:empty { margin: 0; }
    ul { display: flex; flex-wrap: wrap; gap: .25rem 1rem; padding-inline-start: 1.25rem; margin-block: .25rem; }
    li { min-inline-size: 0; max-inline-size: 100%; overflow-wrap: anywhere; font-size: .875rem; }
    li span { margin-inline-start: .375rem; }
  `,
})
export class AqWorkspaceDraftPresence {
  readonly workspaceId = input.required<string>();
  readonly formId = input.required<string>();
  readonly forTarget = input(false);
  readonly questions = input.required<readonly SurveyField[]>();
  readonly questionKey = input<string>();
  readonly saveState = input.required<SaveState>();

  private readonly realtime = inject(RealtimeFacade);
  private readonly api = inject(AqApi);
  private readonly owner = createLocalOpaqueId('aq-editor-presence');
  private readonly routeAuthorized = signal(0);
  private readonly i18n = inject(I18nService);
  private readonly activity = toObservable(computed(() => ({
    questionKey: this.questionKey(), saveState: this.saveState(),
  }))).pipe(distinctUntilChanged((previous, next) =>
    previous.questionKey === next.questionKey && previous.saveState === next.saveState));
  protected readonly copy = computed(() => labels[this.i18n.locale()]);
  protected readonly roster = signal<Collaborator[] | null>([]);
  protected readonly collaborators = computed(() => this.roster() ?? []);
  protected readonly visible = computed(() => this.collaborators().slice(0, 6).map(collaborator => ({
    ...collaborator,
    position: this.questions().findIndex(question => question.fieldKey === collaborator.questionKey) + 1,
  })));

  constructor() {
    effect(onCleanup => {
      const workspaceId = this.workspaceId();
      const formId = this.formId();
      const path = this.presencePath(workspaceId, formId);
      const unregister = untracked(() => this.realtime.registerSubscription(this.owner,
        { subscriptionType: 'workspace', resourceId: workspaceId }, () => this.routeAuthorized.update(value => value + 1)));
      onCleanup(() => {
        const binding = this.realtime.workspaceEditorPresenceBinding(workspaceId);
        if (binding) {
          this.api.command('PUT', path, { ...binding, saveState: 'left' })
            .pipe(take(1), catchError(() => EMPTY)).subscribe();
        }
        unregister();
      });
    });

    effect(onCleanup => {
      const workspaceId = this.workspaceId();
      const path = this.presencePath(workspaceId, this.formId());
      this.routeAuthorized();
      this.realtime.authorizationRevision();
      const connected = this.realtime.isSynchronized();
      this.roster.set(connected ? [] : null);
      if (!connected) return;

      const refresh = untracked(() => merge(this.activity, timer(15_000, 15_000)).pipe(switchMap(() => {
        const binding = this.realtime.workspaceEditorPresenceBinding(workspaceId);
        if (!binding) return of(null);
        return this.api.command<Collaborator[]>('PUT', path, {
          ...binding, saveState: this.saveState(), questionKey: this.questionKey(),
        }).pipe(catchError(() => of(null)));
      })).subscribe(roster => this.roster.set(roster)));
      onCleanup(() => refresh.unsubscribe());
    });
  }

  private presencePath(workspaceId: string, formId: string): string {
    const collection = this.forTarget() ? 'survey-targets' : 'survey-forms';
    return 'workspaces/' + aqSegment(workspaceId) + '/' + collection + '/' + aqSegment(formId) + '/editor-presence';
  }
}
