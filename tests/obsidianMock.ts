import { parse, stringify } from "yaml";

export function parseYaml(text: string): unknown {
	return parse(text) as unknown;
}

export function stringifyYaml(value: unknown): string {
	return stringify(value);
}

export class TFile {
	path: string;
	name: string;
	basename: string;
	extension: string;

	constructor(path: string) {
		this.path = path;
		this.name = path.split("/").pop() || path;
		const dotIndex = this.name.lastIndexOf(".");
		this.extension = dotIndex >= 0 ? this.name.slice(dotIndex + 1) : "";
		this.basename = dotIndex >= 0 ? this.name.slice(0, dotIndex) : this.name;
	}
}

export class TFolder {}

export class Notice {
	constructor(_message?: string) {}
}

export const Platform = {
	isWin: false,
	isDesktop: true,
	isMacOS: false,
};

export class FileSystemAdapter {}
export class App {}
export class Plugin {}
export class Modal {}
export class SuggestModal {}
export class Setting {}
export class PluginSettingTab {}

export function request(): Promise<string> {
	return Promise.reject(
		new Error("Obsidian request is not mocked in tests.")
	);
}

export function requestUrl(): Promise<never> {
	return Promise.reject(
		new Error("Obsidian requestUrl is not mocked in tests.")
	);
}
