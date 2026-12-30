const widths = [1536, 1366, 768, 390, 320];
const repeatCount = 8;
const statuses = ['passed', 'failed', 'timedOut', 'interrupted'];
const target = 'keeps Announcement publish validation and preserved failures accessible at 320px';

function samples(value) {
  if (!Array.isArray(value) || value.length > 24) throw new Error('Invalid announcement scroll samples');
  return value.map(({ elapsedMs, top, focused, documentTop }) => {
    if (!Number.isSafeInteger(elapsedMs) || elapsedMs < 0 || !Number.isFinite(top) ||
        !Number.isFinite(documentTop) || typeof focused !== 'boolean') {
      throw new Error('Invalid announcement scroll sample');
    }
    return { elapsedMs, top, focused, documentTop };
  });
}

export default class AnnouncementScrollReporter {
  completed = new Set();
  invalid = false;

  onBegin(_config, suite) {
    const tests = suite.allTests();
    this.invalid = tests.length !== repeatCount || tests.some(test =>
      test.title !== target || test.parent.project()?.name !== 'chromium-mobile');
  }

  onTestEnd(test, result) {
    try {
      const repeat = test.repeatEachIndex;
      if (this.invalid || !Number.isInteger(repeat) || repeat < 0 || repeat >= repeatCount ||
          this.completed.has(repeat) || result.retry !== 0 || !statuses.includes(result.status)) {
        throw new Error('Invalid announcement scroll test outcome');
      }
      this.completed.add(repeat);
      const attachments = result.attachments.filter(item => item.name === 'announcement-scroll-diagnostic');
      if (attachments.length === 0 && result.status !== 'passed') {
        console.log(JSON.stringify({ repeat, status: result.status, observations: null }));
        return;
      }
      const [attachment] = attachments;
      if (attachments.length !== 1 || !attachment.body || attachment.body.length > 24_000) {
        throw new Error('Invalid announcement scroll attachment');
      }
      const observations = JSON.parse(attachment.body.toString('utf8'));
      if (!Array.isArray(observations) || observations.length > widths.length ||
          (result.status === 'passed' && observations.length !== widths.length)) {
        throw new Error('Invalid announcement scroll observation count');
      }
      const projected = observations.map(({ width, scrollable, pageDown, home }, index) => {
        if (width !== widths[index] || typeof scrollable !== 'boolean') {
          throw new Error('Invalid announcement scroll viewport');
        }
        return { width, scrollable, pageDown: samples(pageDown), home: samples(home) };
      });
      console.log(JSON.stringify({ repeat, status: result.status, observations: projected }));
    } catch {
      this.invalid = true;
      console.log('Announcement scroll diagnostic received incomplete or invalid evidence.');
    }
  }

  onEnd() {
    if (this.invalid || this.completed.size !== repeatCount) {
      return { status: 'failed' };
    }
  }
}
