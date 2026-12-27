import { I18nService } from '../../../core/i18n/i18n.service';
import { ChangeDetectionStrategy, Component, Input, inject } from '@angular/core';
import { RouterLink } from '@angular/router';

export interface AppBreadcrumbItem {
  readonly key?: string;
  readonly label: string;
  readonly url?: string;
}

@Component({
  changeDetection: ChangeDetectionStrategy.Eager,
  selector: 'app-breadcrumbs',
  standalone: true,
  imports: [RouterLink],
  template: `
    <nav class="breadcrumbs" [attr.aria-label]="ariaLabel ?? i18n.translate('shared.breadcrumbs')">
      <ol role="list">
        @for (item of items; track item.key ?? $index; let last = $last) {
          <li>
            @if (item.url && !last) {
              <a [routerLink]="item.url">{{ item.label }}</a>
            } @else {
              <span [attr.aria-current]="last ? 'page' : null">{{ item.label }}</span>
            }
            @if (!last) {
              <span class="breadcrumbs__separator" aria-hidden="true">/</span>
            }
          </li>
        }
      </ol>
    </nav>
  `,
  styles: [
    `
      :host {
        display: block;
        min-inline-size: 0;
        font-size: var(--coglatas-font-size-sm);
      }

      ol {
        display: flex;
        flex-wrap: wrap;
        gap: var(--coglatas-space-2);
        align-items: center;
        margin: 0;
        padding: 0;
        list-style: none;
        color: var(--coglatas-color-text-secondary);
      }

      li {
        display: flex;
        align-items: center;
        gap: var(--coglatas-space-2);
        min-inline-size: 0;
        max-inline-size: 100%;
      }

      .breadcrumbs__separator {
        flex: none;
        color: var(--coglatas-color-text-muted);
      }

      a {
        min-inline-size: 0;
        color: var(--coglatas-color-action-primary);
        font-weight: 700;
        overflow-wrap: anywhere;
      }

      a:focus-visible {
        outline: var(--coglatas-focus-outline);
        outline-offset: 2px;
      }

      [aria-current='page'] {
        min-inline-size: 0;
        overflow: hidden;
        color: var(--coglatas-color-text-primary);
        font-weight: 700;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    `
  ],
})
export class AppBreadcrumbsComponent {
  readonly i18n = inject(I18nService);
  @Input() ariaLabel?: string;
  @Input() items: readonly AppBreadcrumbItem[] = [];
}
