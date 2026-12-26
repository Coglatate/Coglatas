import type { Meta, StoryObj } from '@storybook/angular';
import { expect, fn, userEvent, within } from 'storybook/test';
import { CoglatasFileUploaderComponent } from './coglatas-file-uploader.component';

const meta: Meta<CoglatasFileUploaderComponent> = {
  title: 'Shared/File uploader',
  component: CoglatasFileUploaderComponent,
  args: { ariaLabel: 'Document intake' },
};
export default meta;
type Story = StoryObj<CoglatasFileUploaderComponent>;

export const NativeSelection: Story = {
  args: { filesSelected: fn() },
  play: async ({ args, canvasElement }) => {
    const file = new File(['Fixture document'], 'project-notes.txt', { type: 'text/plain' });
    const input = within(canvasElement).getByLabelText('Document intake', { selector: 'input' });
    await expect(input).toBeEnabled();
    await userEvent.upload(input, file);
    await userEvent.upload(input, file);
    await expect(args.filesSelected).toHaveBeenCalledTimes(2);
    await expect(args.filesSelected).toHaveBeenLastCalledWith([file]);
  },
};

export const IntakeUnavailableDuringTransfer: Story = {
  args: {
    canUpload: false,
    uploading: true,
    progressPercent: 37,
    items: [
      { clientRequestId: 'active', fileName: 'project-notes.txt', state: 'uploading' },
      { clientRequestId: 'failed', fileName: 'appendix.txt', state: 'failed' },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText('Document intake', { selector: 'input' })).toBeDisabled();
    await expect(canvas.getByRole('progressbar')).toHaveAttribute('value', '37');
    const [choose, cancel, retry] = canvas.getAllByRole('button');
    await expect(choose).toBeDisabled();
    await expect(cancel).toBeEnabled();
    await expect(retry).toBeDisabled();
  },
};
