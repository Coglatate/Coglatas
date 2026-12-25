import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, output } from '@angular/core';
import { I18nService } from '../../core/i18n/i18n.service';
import { aqNumericComparisons, readBranchDecimal, type AqBranchDecimal } from './aq-branch-decimal';

export type BranchGroupKind = 'all' | 'any';
export type BranchComparisonKind =
  | 'isAbsent' | 'isPresent' | 'equal' | 'notEqual' | 'lessThan' | 'atMost' | 'greaterThan' | 'atLeast' | 'containsOption';

export interface BranchComparison {
  kind: 'comparison';
  fieldKey: string;
  comparison: BranchComparisonKind;
  operand?: boolean | string | number | AqBranchDecimal;
}

export interface BranchGroup {
  kind: BranchGroupKind;
  children: readonly BranchExpression[];
}

export type BranchExpression = BranchComparison | BranchGroup;

function expressionDepth(node: BranchExpression): number {
  return node.kind === 'comparison' ? 1 : 1 + Math.max(...node.children.map(expressionDepth));
}

export function readRoundTripExpression(value: unknown): BranchExpression | null {
  if (!value || typeof value !== 'object' || !('kind' in value)) return null;
  if ((value.kind === 'all' || value.kind === 'any') && 'children' in value && Array.isArray(value.children)) {
    if (!value.children.length || Object.keys(value).length !== 2) return null;
    const children = value.children.map(readRoundTripExpression);
    return children.every(child => child !== null) ? { kind: value.kind, children } : null;
  }
  if (value.kind !== 'comparison' || !('fieldKey' in value) || typeof value.fieldKey !== 'string' ||
      !('comparison' in value) || typeof value.comparison !== 'string') return null;
  const { fieldKey, comparison } = value;
  if (comparison === 'isAbsent' || comparison === 'isPresent') {
    return Object.keys(value).length === 3 ? { kind: 'comparison', fieldKey, comparison } : null;
  }
  if (!('operand' in value) || Object.keys(value).length !== 4) return null;
  const decimal = readBranchDecimal(value.operand);
  const numeric = aqNumericComparisons.find(operator => operator === comparison);
  if (decimal && numeric) return { kind: 'comparison', fieldKey, comparison: numeric, operand: decimal };
  if ((comparison !== 'equal' && comparison !== 'notEqual' && comparison !== 'containsOption') ||
      (typeof value.operand !== 'string' && typeof value.operand !== 'boolean')) return null;
  return { kind: 'comparison', fieldKey, comparison, operand: value.operand };
}

export function updateBranchExpression(
  root: BranchExpression, target: BranchExpression, replacement: BranchExpression | null,
): BranchExpression | null {
  if (root === target) return replacement;
  if (root.kind === 'comparison') return root;
  const children = root.children
    .map(child => updateBranchExpression(child, target, replacement))
    .filter(child => child !== null);
  if (!children.length) return root;
  return children.length === root.children.length && children.every((child, index) => child === root.children[index])
    ? root : { ...root, children };
}

const copy = {
  en: {
    all: 'All conditions', any: 'Any condition', operator: 'Match', add: 'Add comparison here',
    group: 'Wrap in a group', unwrap: 'Unwrap group', remove: 'Remove from group',
  },
  ja: {
    all: 'すべての条件', any: 'いずれかの条件', operator: '一致する条件', add: 'ここに比較条件を追加',
    group: 'グループで囲む', unwrap: 'グループを解除', remove: 'グループから削除',
  },
} as const;

@Component({
  selector: 'app-aq-branch-expression-editor',
  imports: [NgTemplateOutlet],
  template: `
    <ng-container [ngTemplateOutlet]="nodeView" [ngTemplateOutletContext]="{ $implicit: expression(), removable: false, depth: 1 }" />
    <ng-template #nodeView let-node let-removable="removable" let-depth="depth">
      <div class="aq-expression-node">
        @if (node.kind === 'comparison') {
          <p>{{ label()(node) }}</p>
        } @else {
          <label>{{ labels().operator }}
            <select #kind [disabled]="disabled()" (change)="changeKind(node, kind.value)">
              <option value="all" [selected]="node.kind === 'all'">{{ labels().all }}</option>
              <option value="any" [selected]="node.kind === 'any'">{{ labels().any }}</option>
            </select>
          </label>
          <ul role="list">
            @for (child of node.children; track $index) {
              <li><ng-container [ngTemplateOutlet]="nodeView" [ngTemplateOutletContext]="{
                $implicit: child, removable: node.children.length > 1, depth: depth + 1
              }" /></li>
            }
          </ul>
          <button type="button" [disabled]="disabled() || depth >= maximumDepth" [attr.aria-pressed]="targetGroup() === node"
            (click)="addComparison.emit(node)">{{ labels().add }}</button>
          @if (node.children.length === 1) {
            <button type="button" [disabled]="disabled()" (click)="update(node, node.children[0])">{{ labels().unwrap }}</button>
          }
        }
        <div class="aq-expression-actions">
          <button type="button" [disabled]="disabled() || depth + nodeDepth(node) > maximumDepth" (click)="wrap(node)">
            {{ labels().group }}
          </button>
          @if (removable) {
            <button type="button" [disabled]="disabled()" (click)="update(node, null)">{{ labels().remove }}</button>
          }
        </div>
      </div>
    </ng-template>
  `,
  styles: `
    :host { display: block; min-inline-size: 0; max-inline-size: 100%; }
    .aq-expression-node { min-inline-size: 0; }
    .aq-expression-node p { margin: 0; overflow-wrap: anywhere; }
    .aq-expression-node ul {
      display: grid;
      gap: .6rem;
      border-inline-start: 1px solid var(--coglatas-color-border-strong);
      margin: .6rem 0;
      padding-inline-start: .5rem;
      list-style: none;
    }
    .aq-expression-actions { display: flex; flex-wrap: wrap; gap: .35rem; margin-block-start: .35rem; }
    :is(button, select) { min-block-size: 2.75rem; max-inline-size: 100%; }
    [aria-pressed='true'] { border-color: var(--coglatas-color-action-primary); }
  `,
})
export class AqBranchExpressionEditor {
  readonly expression = input.required<BranchExpression>();
  readonly label = input.required<(expression: BranchExpression) => string>();
  readonly targetGroup = input<BranchGroup | null>(null);
  readonly disabled = input(false);
  readonly changed = output<BranchExpression>();
  readonly addComparison = output<BranchGroup>();
  // The server snapshot has 28 JSON levels. Each group adds its object and children array.
  protected readonly maximumDepth = 12;
  protected readonly nodeDepth = expressionDepth;
  private readonly i18n = inject(I18nService);
  protected readonly labels = computed(() => copy[this.i18n.locale()]);

  protected update(node: BranchExpression, replacement: BranchExpression | null): void {
    if (this.disabled()) return;
    const expression = updateBranchExpression(this.expression(), node, replacement);
    if (expression && expression !== this.expression()) this.changed.emit(expression);
  }

  protected changeKind(node: BranchGroup, kind: string): void {
    if ((kind === 'all' || kind === 'any') && kind !== node.kind) this.update(node, { ...node, kind });
  }

  protected wrap(node: BranchExpression): void {
    this.update(node, { kind: 'all', children: [node] });
  }
}
