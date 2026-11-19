import { ItemView, TFile } from 'obsidian';
import type { WorkspaceLeaf } from 'obsidian';
import type { AnalysisRun, AnalysisRunStatus, PaperAnalysisHistory } from './paperAnalysisHistory';

export const PAPER_ANALYSIS_VIEW_TYPE = 'scholar-paper-analysis';

const STATUS_LABELS: Record<AnalysisRunStatus, string> = {
	queued: 'Queued',
	running: 'Running',
	cancelling: 'Cancelling',
	completed: 'Completed',
	failed: 'Failed',
	'timed-out': 'Timed out',
	cancelled: 'Cancelled',
	interrupted: 'Interrupted',
};

interface RunRow {
	run?: AnalysisRun;
	el: HTMLElement;
	title: HTMLElement;
	status: HTMLElement;
	stage: HTMLElement;
	spinner: HTMLElement;
	details: HTMLDetailsElement;
	log: HTMLElement;
}

/** A subscriber only: the service and history outlive this workspace leaf. */
export class PaperAnalysisView extends ItemView {
	private unsubscribe?: () => void;
	private root?: HTMLElement;
	private heading?: HTMLElement;
	private warning?: HTMLElement;
	private feedback?: HTMLElement;
	private empty?: HTMLElement;
	private cancelButton?: HTMLButtonElement;
	private clearButton?: HTMLButtonElement;
	private activeSection?: HTMLElement;
	private queuedSection?: HTMLElement;
	private recentSection?: HTMLElement;
	private activeList?: HTMLElement;
	private queuedList?: HTMLElement;
	private recentList?: HTMLElement;
	private rows = new Map<string, RunRow>();
	private expanded = new Set<string>();

	constructor(
		leaf: WorkspaceLeaf,
		private readonly history: PaperAnalysisHistory,
		private readonly cancel: () => void,
	) {
		super(leaf);
	}

	getViewType(): string { return PAPER_ANALYSIS_VIEW_TYPE; }
	getDisplayText(): string { return 'Paper analysis'; }
	getIcon(): string { return 'activity'; }

	onOpen(): Promise<void> {
		this.unsubscribe?.();
		this.contentEl.empty();
		this.rows.clear();
		this.contentEl.addClass('paper-analysis-view');
		this.root = this.contentEl.createDiv({ cls: 'paper-analysis-sidebar' });
		this.heading = this.root.createEl('h2', { text: 'Paper analysis' });
		this.heading.tabIndex = -1;
		this.warning = this.root.createDiv({ cls: 'paper-analysis-warning' });
		this.warning.setAttribute('role', 'status');
		const actions = this.root.createDiv({ cls: 'paper-analysis-actions' });
		this.cancelButton = actions.createEl('button', { text: 'Cancel all analyses' });
		this.cancelButton.onclick = () => this.cancel();
		this.clearButton = actions.createEl('button', { text: 'Clear completed history' });
		this.clearButton.onclick = () => this.history.clearCompleted();
		this.feedback = this.root.createDiv({ cls: 'paper-analysis-feedback' });
		this.feedback.setAttribute('role', 'status');
		this.feedback.setAttribute('aria-live', 'polite');
		this.empty = this.root.createEl('p', {
			cls: 'paper-analysis-empty',
			text: 'No paper analyses yet. Use the Analyze paper with Oh My Pi command from a paper note to begin.',
		});
		[this.activeSection, this.activeList] = this.createSection('Current analysis');
		[this.queuedSection, this.queuedList] = this.createSection('Queued papers');
		[this.recentSection, this.recentList] = this.createSection('Recent analyses');
		this.unsubscribe = this.history.subscribe(() => this.render());
		this.render();
		return Promise.resolve();
	}

	onClose(): Promise<void> {
		this.unsubscribe?.();
		this.unsubscribe = undefined;
		this.rows.clear();
		this.contentEl.empty();
		this.root = undefined;
		return Promise.resolve();
	}

	private createSection(title: string): [HTMLElement, HTMLElement] {
		const section = this.root!.createEl('section', { cls: 'paper-analysis-section' });
		section.createEl('h3', { text: title });
		return [section, section.createDiv({ cls: 'paper-analysis-list' })];
	}

	private render(): void {
		if (!this.root) return;
		const scrollTop = this.contentEl.scrollTop;
		const focused = this.contentEl.doc.activeElement;
		const hadFocus = focused !== null && this.root.contains(focused);
		const runs = this.history.runs;
		const scrollLeft = this.contentEl.scrollLeft;
		const current = runs.filter(run => run.status === 'running' || (run.status === 'cancelling' && run.startedAt !== undefined));
		const queued = runs.filter(run => run.status === 'queued' || (run.status === 'cancelling' && run.startedAt === undefined));
		const recent = runs.filter(run => !this.isActive(run)).reverse();
		const ids = new Set(runs.map(run => run.id));
		for (const [id, row] of this.rows) {
			if (!ids.has(id)) {
				row.el.remove();
				this.rows.delete(id);
				this.expanded.delete(id);
			}
		}
		this.warning!.textContent = this.history.warning ?? '';
		this.warning!.hidden = !this.history.warning;
		this.empty!.hidden = runs.length > 0;
		this.cancelButton!.disabled = !runs.some(run => this.isActive(run) && run.status !== 'cancelling');
		this.clearButton!.disabled = recent.length === 0;
		this.syncList(this.activeSection!, this.activeList!, current);
		this.syncList(this.queuedSection!, this.queuedList!, queued);
		this.syncList(this.recentSection!, this.recentList!, recent);
		// Moving a keyed row between sections can blur its focused control.
		if (hadFocus && this.contentEl.doc.activeElement !== focused) {
			if (this.root.contains(focused)) (focused as HTMLElement).focus({ preventScroll: true });
			else this.heading!.focus({ preventScroll: true });
		}
		this.contentEl.scrollTop = scrollTop;
		this.contentEl.scrollLeft = scrollLeft;
	}

	private isActive(run: AnalysisRun): boolean {
		return run.status === 'queued' || run.status === 'running' || run.status === 'cancelling';
	}

	private syncList(section: HTMLElement, list: HTMLElement, runs: readonly AnalysisRun[]): void {
		section.hidden = runs.length === 0;
		let next = list.firstElementChild;
		for (const run of runs) {
			let row = this.rows.get(run.id);
			if (!row) {
				row = this.createRow(run.id);
				this.rows.set(run.id, row);
			}
			this.updateRow(row, run);
			if (row.el !== next) list.insertBefore(row.el, next);
			next = row.el.nextElementSibling;
		}
	}

	private createRow(id: string): RunRow {
		const el = this.contentEl.doc.createElement('article');
		el.className = 'paper-analysis-run';
		const title = el.createDiv({ cls: 'paper-analysis-title' });
		const status = el.createDiv({ cls: 'paper-analysis-status' });
		const progress = el.createDiv({ cls: 'paper-analysis-stage-line' });
		const spinner = progress.createSpan({ cls: 'paper-analysis-spinner' });
		spinner.setAttribute('aria-hidden', 'true');
		const stage = progress.createSpan({ cls: 'paper-analysis-stage' });
		stage.setAttribute('aria-live', 'polite');
		stage.setAttribute('aria-atomic', 'true');
		const actions = el.createDiv({ cls: 'paper-analysis-actions' });
		const open = actions.createEl('button', { text: 'Open note' });
		open.onclick = () => { void this.openNote(id); };
		const copy = actions.createEl('button', { text: 'Copy log' });
		copy.onclick = () => { void this.copyLog(id); };
		const details = el.createEl('details', { cls: 'paper-analysis-details' });
		details.open = this.expanded.has(id);
		details.createEl('summary', { text: 'Event log' });
		const log = details.createEl('pre', { cls: 'paper-analysis-log' });
		details.ontoggle = () => {
			if (details.open) this.expanded.add(id);
			else this.expanded.delete(id);
		};
		return { el, title, status, stage, spinner, details, log };
	}

	private updateRow(row: RunRow, run: AnalysisRun): void {
		if (row.run === run) return;
		row.run = run;
		this.setText(row.title, run.title || run.notePath);
		this.setText(row.status, `${STATUS_LABELS[run.status]} · ${run.automatic ? 'Automatic' : 'Manual'} · ${new Date(run.createdAt).toLocaleString()}`);
		this.setText(row.stage, run.stage);
		row.stage.parentElement!.hidden = !this.isActive(run);
		row.spinner.hidden = run.status !== 'running' && run.status !== 'cancelling';
		const logScroll = row.log.scrollTop;
		const logScrollLeft = row.log.scrollLeft;
		this.setText(row.log, run.events.map(event => `[${new Date(event.time).toLocaleString()}] ${event.message}`).join('\n'));
		row.log.scrollTop = logScroll;
		row.log.scrollLeft = logScrollLeft;
	}

	private setText(element: HTMLElement, text: string): void {
		if (element.textContent !== text) element.textContent = text;
	}

	private async openNote(id: string): Promise<void> {
		const run = this.history.runs.find(candidate => candidate.id === id);
		if (!run) return;
		const file = this.app.vault.getAbstractFileByPath(run.notePath);
		if (!(file instanceof TFile)) {
			this.showFeedback('The paper note no longer exists.');
			return;
		}
		try {
			await this.app.workspace.getLeaf('tab').openFile(file);
		} catch {
			this.showFeedback('Could not open the paper note.');
		}
	}

	private async copyLog(id: string): Promise<void> {
		const root = this.root;
		try {
			await navigator.clipboard.writeText(this.history.logText(id));
			if (this.root === root) this.showFeedback('Analysis log copied.');
		} catch {
			if (this.root === root) this.showFeedback('Could not copy the analysis log. Clipboard access may be unavailable.');
		}
	}

	private showFeedback(message: string): void {
		if (this.root && this.feedback) this.feedback.textContent = message;
	}
}
