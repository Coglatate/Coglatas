import { Component, computed, DestroyRef, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { distinctUntilChanged, map, type Subscription } from 'rxjs';

import { I18nService } from '../../core/i18n/i18n.service';
import { RealtimeFacade } from '../../core/realtime/realtime.facade';
import { createLocalOpaqueId } from '../../core/security/client-id';
import { AqApi, type AqEventScope } from './aq-api';
import { AqEventDetailsEditor } from './aq-event-details-editor';
import { AqEventOverview } from './aq-event-overview';

const copy = {
  en: {
    navigation: 'Event navigation', management: 'Event management', schedule: 'Schedule',
    heading: 'General information', description: 'Description', loading: 'Loading event details…',
    unavailable: 'The event details are unavailable.', reload: 'Reload event details', saved: 'Event details saved.',
  },
  ja: {
    navigation: '発表イベントのナビゲーション', management: 'イベント管理', schedule: 'スケジュール',
    heading: '一般情報', description: '説明', loading: 'イベントの詳細を読み込んでいます…',
    unavailable: 'イベントの詳細を取得できません。', reload: 'イベントの詳細を再読み込み', saved: 'イベントの詳細を保存しました。',
  },
} as const;

@Component({
  selector: 'app-aq-event-general',
  imports: [RouterLink, AqEventDetailsEditor, AqEventOverview],
  styleUrl: './aq-page.css',
  styles: ['.aq-event-description { white-space: pre-wrap; overflow-wrap: anywhere; }'],
  template: `
    <section class="aq-page" [attr.lang]="i18n.localeTag()" aria-labelledby="aq-event-general-title">
      <nav class="aq-actions" [attr.aria-label]="labels().navigation">
        <a [routerLink]="['/aq/manage', eventId()]">{{ labels().management }}</a>
        @if (scope()) {
          <a [routerLink]="['/aq/manage', eventId(), 'schedule']">{{ labels().schedule }}</a>
        }
      </nav>
      <header class="aq-header">
        <h1 id="aq-event-general-title">{{ labels().heading }}</h1>
        @if (scope()?.title; as title) { <p class="aq-meta">{{ title }}</p> }
      </header>
      @if (loading()) { <p role="status">{{ labels().loading }}</p> }
      @if (unavailable()) {
        <p role="alert">{{ labels().unavailable }}</p>
        <button type="button" (click)="load()">{{ labels().reload }}</button>
      }
      @if (scope(); as event) {
        @if (saved()) { <p role="status">{{ labels().saved }}</p> }
        <app-aq-event-overview [event]="event" />
        @if (event.description; as description) {
          <section class="aq-panel" aria-labelledby="aq-event-description">
            <h2 id="aq-event-description">{{ labels().description }}</h2>
            <p class="aq-event-description">{{ description }}</p>
          </section>
        }
        @if (event.canManage === true) {
          <app-aq-event-details-editor [event]="event" [generalOnly]="true" (saved)="reloadSavedEvent(event)" />
          <button type="button" (click)="load()">{{ labels().reload }}</button>
        }
      }
    </section>
  `,
})
export class AqEventGeneral {
  private readonly api = inject(AqApi);
  private readonly destroy = inject(DestroyRef);
  private readonly editor = viewChild(AqEventDetailsEditor);
  protected readonly i18n = inject(I18nService);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);
  protected readonly eventId = signal('');
  protected readonly scope = signal<AqEventScope | null>(null);
  protected readonly loading = signal(false);
  protected readonly unavailable = signal(false);
  protected readonly saved = signal(false);
  private request?: Subscription;

  constructor() {
    const realtime = inject(RealtimeFacade);
    this.destroy.onDestroy(realtime.registerProtectedStateClearer(createLocalOpaqueId('event-general'), () => {
      this.reset();
      this.unavailable.set(true);
    }));
    this.destroy.onDestroy(realtime.registerCatchUp(createLocalOpaqueId('event-general-catch-up'), () => {
      if (!this.editor()?.hasOpenEdit()) this.load();
    }));
    inject(ActivatedRoute).paramMap.pipe(
      map(params => (params.get('eventId') ?? '').toLowerCase()),
      distinctUntilChanged(),
      takeUntilDestroyed(this.destroy),
    ).subscribe(id => {
      this.eventId.set(id);
      this.load();
    });
  }

  protected reloadSavedEvent(event: AqEventScope): void {
    if (this.scope() === event) this.load(true);
  }

  protected load(afterSave = false): void {
    this.reset();
    const id = this.eventId();
    if (!id) {
      this.unavailable.set(true);
      return;
    }

    this.loading.set(true);
    this.request = this.api.eventScope(id).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: event => {
        this.loading.set(false);
        if (event.id !== id || !event.projectId) {
          this.unavailable.set(true);
          return;
        }
        this.scope.set(event);
        this.saved.set(afterSave && event.canManage === true);
      },
      error: () => {
        this.loading.set(false);
        this.unavailable.set(true);
      },
    });
  }

  private reset(): void {
    this.request?.unsubscribe();
    this.scope.set(null);
    this.loading.set(false);
    this.unavailable.set(false);
    this.saved.set(false);
  }
}
