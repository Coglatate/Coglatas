import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { LucideCircle, LucideCircleAlert, LucideTriangleAlert } from '@lucide/angular';

import {
  ANNOUNCEMENT_PRIORITY_DEFINITIONS,
  type AnnouncementPriority
} from '../announcements.types';

@Component({
  changeDetection: ChangeDetectionStrategy.Eager,
  selector: 'app-announcement-priority-badge',
  imports: [LucideCircle, LucideCircleAlert, LucideTriangleAlert],
  standalone: true,
  templateUrl: './announcement-priority-badge.component.html',
  styleUrl: './announcement-priority-badge.component.scss'
})
export class AnnouncementPriorityBadgeComponent {
  @Input({ required: true }) priority: AnnouncementPriority = 'normal';

  readonly definitions = ANNOUNCEMENT_PRIORITY_DEFINITIONS;
}
