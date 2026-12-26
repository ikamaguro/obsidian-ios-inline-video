import { App, PluginSettingTab, Setting } from "obsidian";
import type IOSInlineVideoPlugin from "./main";
import { ControlMode, LONG_PRESS_RATES, PLAYBACK_RATES } from "./types";

export class InlineVideoSettingTab extends PluginSettingTab {
	plugin: IOSInlineVideoPlugin;

	constructor(app: App, plugin: IOSInlineVideoPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl("h2", { text: "iOS Inline Video 設定" });

		new Setting(containerEl)
			.setName("プレイヤーコントロール方式")
			.setDesc(
				"「カスタムインラインプレイヤー」ではサムネイルをタップすると全画面のアプリ内プレイヤーが開き、iOS標準ビューワーへの遷移を防ぎます。"
			)
			.addDropdown((dropdown) =>
				dropdown
					.addOption("custom", "カスタムインラインプレイヤー（推奨）")
					.addOption("native", "標準コントロール + playsinline のみ")
					.setValue(this.plugin.settings.controlMode)
					.onChange(async (value) => {
						this.plugin.settings.controlMode = value as ControlMode;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("長押し時の倍速")
			.setDesc("全画面モードで画面を長押ししている間の再生速度です（指を離すと元の速度に戻ります）。")
			.addDropdown((dropdown) => {
				for (const rate of LONG_PRESS_RATES) {
					dropdown.addOption(String(rate), `${rate}x`);
				}
				dropdown.setValue(String(this.plugin.settings.longPressPlaybackRate)).onChange(async (value) => {
					this.plugin.settings.longPressPlaybackRate = Number(value);
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName("デフォルト再生速度")
			.setDesc("動画を読み込んだ際の通常の再生速度です。")
			.addDropdown((dropdown) => {
				for (const rate of PLAYBACK_RATES) {
					dropdown.addOption(String(rate), `${rate}x`);
				}
				dropdown.setValue(String(this.plugin.settings.defaultPlaybackRate)).onChange(async (value) => {
					this.plugin.settings.defaultPlaybackRate = Number(value);
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName("スキップ秒数")
			.setDesc("戻る／進むボタン、および左右ダブルタップで移動する秒数です。")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("5", "5秒")
					.addOption("10", "10秒")
					.addOption("15", "15秒")
					.addOption("30", "30秒")
					.setValue(String(this.plugin.settings.skipSeconds))
					.onChange(async (value) => {
						this.plugin.settings.skipSeconds = Number(value);
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("サムネイルの最大高さ（画面比）")
			.setDesc("ノート内の動画サムネイルが縦に長くなりすぎるのを防ぎます。")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("0", "制限なし")
					.addOption("50", "画面の 50%")
					.addOption("65", "画面の 65%（推奨）")
					.addOption("80", "画面の 80%")
					.setValue(String(this.plugin.settings.maxHeightVh))
					.onChange(async (value) => {
						this.plugin.settings.maxHeightVh = Number(value);
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("ローカル動画のみ対象にする")
			.setDesc("Vault内のローカル動画のみにインラインプレイヤーを適用します（外部URLの動画は除外）。")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.localVideosOnly).onChange(async (value) => {
					this.plugin.settings.localVideosOnly = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("ダブルタップでシーク")
			.setDesc("全画面モードで左側ダブルタップで巻き戻し、右側ダブルタップで早送りします。")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.enableDoubleTapSeek).onChange(async (value) => {
					this.plugin.settings.enableDoubleTapSeek = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("他の動画を自動で一時停止")
			.setDesc("別の動画を再生したときに、再生中の他のインライン動画を自動で一時停止します。")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.autoPauseOthers).onChange(async (value) => {
					this.plugin.settings.autoPauseOthers = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("デフォルトでループ再生")
			.setDesc("短いクリップや繰り返し視聴する動画に便利です。")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.defaultLoop).onChange(async (value) => {
					this.plugin.settings.defaultLoop = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("デフォルトでミュート")
			.setDesc("再生開始時の音声をミュート状態にします。")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.defaultMuted).onChange(async (value) => {
					this.plugin.settings.defaultMuted = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("iOSサムネイル表示の自動補正（#t=0.001）")
			.setDesc("iPhoneで動画の最初のフレームが真っ黒になる現象を防ぎます（既存の開始時間指定は維持されます）。")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.firstFramePreviewFix).onChange(async (value) => {
					this.plugin.settings.firstFramePreviewFix = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("ライブプレビューでキーボード表示を抑制")
			.setDesc("編集モード中に動画サムネイルをタップしてもiPhoneのソフトウェアキーボードが開きにくくなります。")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.preventLivePreviewKeyboard).onChange(async (value) => {
					this.plugin.settings.preventLivePreviewKeyboard = value;
					await this.plugin.saveSettings();
				})
			);
	}
}
