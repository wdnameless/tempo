import React from 'react';
import { Monitor, AppWindow, Maximize2, AlertCircle, X } from 'lucide-react';
import { I18nService } from '../../services/i18n';
import type { CaptureSource } from '../../services/screenshots';

export interface SourcePickerProps {
  sources: CaptureSource[];
  onSelect: (source: CaptureSource) => void;
  onClose: () => void;
  hasPermissionError?: boolean;
  isWayland?: boolean;
}

export const SourcePicker: React.FC<SourcePickerProps> = ({
  sources,
  onSelect,
  onClose,
  hasPermissionError = false,
  isWayland = false,
}) => {
  const isRu = I18nService.getLang() === 'ru';

  // If Wayland, window sources are unavailable (R14 Wayland degraded mode)
  const isWaylandSession =
    isWayland ||
    (typeof navigator !== 'undefined' &&
      /linux/i.test(navigator.userAgent || '') &&
      /wayland/i.test(navigator.userAgent || ''));

  const filteredSources = isWaylandSession
    ? sources.filter((s) => s.kind !== 'window')
    : sources;

  const getSourceIcon = (kind: CaptureSource['kind']) => {
    switch (kind) {
      case 'monitor':
        return <Monitor size={16} className="text-blue-400" />;
      case 'window':
        return <AppWindow size={16} className="text-amber-400" />;
      case 'fullscreen':
      default:
        return <Maximize2 size={16} className="text-emerald-400" />;
    }
  };

  return (
    <div
      role="dialog"
      aria-label={isRu ? 'Выбор источника' : 'Select source'}
      className="bg-neutral-900 border border-white/10 rounded-xl shadow-2xl p-4 w-96 text-white text-xs select-none"
    >
      <div className="flex items-center justify-between pb-3 border-b border-white/5">
        <span className="font-semibold text-sm text-neutral-200">
          {isRu ? 'Выбор источника' : 'Select source'}
        </span>
        <button
          type="button"
          onClick={onClose}
          title={isRu ? 'Закрыть' : 'Close'}
          aria-label={isRu ? 'Закрыть' : 'Close'}
          className="p-1 rounded-lg hover:bg-white/10 text-neutral-400 hover:text-white transition-colors cursor-pointer"
        >
          <X size={14} />
        </button>
      </div>

      {hasPermissionError && (
        <div className="mt-3 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-300 flex items-start space-x-2">
          <AlertCircle size={15} className="mt-0.5 shrink-0" />
          <div className="text-[11px] leading-tight">
            <span className="font-semibold block mb-0.5">
              {isRu ? 'Требуется разрешение' : 'Permission required'}
            </span>
            {isRu
              ? 'На macOS откройте «Системные настройки» → «Конфиденциальность и безопасность» → «Запись экрана» и разрешите доступ для Tempo.'
              : 'On macOS, open System Settings → Privacy & Security → Screen Recording and enable Tempo.'}
          </div>
        </div>
      )}

      {isWaylandSession && (
        <div className="mt-3 p-2 rounded-lg bg-blue-500/10 border border-blue-500/20 text-blue-300 text-[11px]">
          {isRu
            ? 'Окна недоступны под Wayland; захват области, монитора и экрана работает через системный портал.'
            : 'Window capture is unavailable on Wayland; region, monitor, and fullscreen capture work via the desktop portal.'}
        </div>
      )}

      <div className="mt-3 space-y-1.5 max-h-60 overflow-y-auto">
        {filteredSources.map((source) => (
          <button
            key={`${source.kind}-${source.id}`}
            type="button"
            onClick={() => onSelect(source)}
            className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-lg bg-white/5 hover:bg-white/10 active:scale-[0.99] transition-all text-left cursor-pointer"
          >
            {getSourceIcon(source.kind)}
            <div className="flex-1 truncate">
              <span className="font-medium text-neutral-200 block truncate">{source.name}</span>
              <span className="text-[10px] text-neutral-400 uppercase tracking-wider">
                {source.kind}
              </span>
            </div>
          </button>
        ))}

        {filteredSources.length === 0 && (
          <div className="py-6 text-center text-neutral-500">
            {isRu ? 'Нет доступных источников' : 'No capture sources available'}
          </div>
        )}
      </div>
    </div>
  );
};
