import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type IOSInlineVideoPlugin from "./main";
import { clearThumbnailCache, getThumbnailCacheStats, THUMB_CACHE_MAX_ENTRIES } from "./thumbCache";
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
			.setName("倍速再生時のみ自動でミュート")
			.setDesc(
				"オンにすると、長押し倍速や 1.25x〜3x の倍速再生中だけ一時的にミュートし、通常速度に戻すと自動で音声を復帰します。iPhone で倍速時の音声処理（ピッチ補正等）を省けるため、カクつきや音ズレの軽減に効果的です。"
			)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.muteOnFastPlayback).onChange(async (value) => {
					this.plugin.settings.muteOnFastPlayback = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("倍速時に音程を維持（ピッチ補正）")
			.setDesc(
				"オン（推奨・iOS標準）にすると倍速時も声の高さを維持します。オフにすると音程は高くなりますが音声処理が簡略化されます。"
			)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.preservePitch).onChange(async (value) => {
					this.plugin.settings.preservePitch = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("ギャラリーサムネイルの抽出位置")
			.setDesc(
				"video-gallery 一覧で表示するサムネイルの時点を選びます。生成したサムネイルは端末内（IndexedDB）に永続キャッシュされるため、2回目以降は再起動後も高速に表示されます。"
			)
			.addDropdown((dropdown) =>
				dropdown
					.addOption("15s", "開始 15 秒（推奨）")
					.addOption("0s", "最速・冒頭フレーム")
					.addOption("3s", "開始 3 秒")
					.addOption("5s", "開始 5 秒")
					.addOption("10s", "開始 10 秒")
					.addOption("10%", "動画の 10% 地点")
					.addOption("20%", "動画の 20% 地点")
					.addOption("25%", "動画の 25% 地点")
					.addOption("35%", "動画の 35% 地点")
					.addOption("50%", "動画の中間（50%）")
					.setValue(this.plugin.settings.galleryThumbPosition)
					.onChange(async (value) => {
						this.plugin.settings.galleryThumbPosition = value;
						await this.plugin.saveSettings();
					})
			);

		const cacheSetting = new Setting(containerEl)
			.setName("サムネイルキャッシュ（端末内）")
			.setDesc(`保存中: 読み込み中...（上限 ${THUMB_CACHE_MAX_ENTRIES} 件・古い順に自動削除）`);

		const refreshCacheStats = () => {
			getThumbnailCacheStats()
				.then(({ count, estimatedBytes }) => {
					const mb = (estimatedBytes / (1024 * 1024)).toFixed(2);
					cacheSetting.setDesc(
						`保存中: ${count} 件（約 ${mb} MB / 上限 ${THUMB_CACHE_MAX_ENTRIES} 件・古い順に自動削除・iCloud同期対象外）`
					);
				})
				.catch(() => {
					cacheSetting.setDesc(`上限 ${THUMB_CACHE_MAX_ENTRIES} 件・古い順に自動削除`);
				});
		};
		refreshCacheStats();

		cacheSetting.addButton((btn) =>
			btn
				.setButtonText("キャッシュを削除")
				.setWarning()
				.onClick(async () => {
					await clearThumbnailCache();
					new Notice("サムネイルキャッシュを削除しました");
					refreshCacheStats();
				})
		);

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
