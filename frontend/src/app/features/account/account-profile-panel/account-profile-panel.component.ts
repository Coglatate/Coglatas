import { ChangeDetectionStrategy, Component, Input, inject } from '@angular/core';

import { I18nService } from '../../../core/i18n/i18n.service';
import { AccountProfileViewModel } from '../account.types';

// Indexed by the backend SystemRole wire value.
const SYSTEM_ROLE_LABELS = [
  'account.role.user',
  'account.role.staff',
  'account.role.teacher',
  'account.role.administrator',
  'account.role.platformOperator',
  'account.role.platformAdministrator',
] as const;

@Component({
  changeDetection: ChangeDetectionStrategy.Eager,
  selector: 'app-account-profile-panel',
  standalone: true,
  templateUrl: './account-profile-panel.component.html',
  styleUrl: './account-profile-panel.component.scss',
})
export class AccountProfilePanelComponent {
  readonly i18n = inject(I18nService);
  @Input({ required: true }) profile!: AccountProfileViewModel;

  protected roleSummary(): string {
    const summary = this.profile.roleSummary;
    if (typeof summary === 'string') {
      return summary;
    }

    const label = SYSTEM_ROLE_LABELS[summary];
    return label ? this.i18n.translate(label) : '';
  }
}
