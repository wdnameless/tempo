import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AIChat, formatChatTimestamp } from '../AIChat';
import { StoreService } from '../../services/store';
import { AICompilerService, type AIActionPlan } from '../../services/aiCompiler';
import type { ChatMessage, AISettings } from '../../types';

vi.mock('../../services/sound', () => ({
  soundService: {
    playCountdownTick: vi.fn(),
    speak: vi.fn(),
  },
}));

vi.mock('../../services/aiGateway', () => ({
  AIGateway: {
    hasKey: vi.fn().mockResolvedValue(false),
    listModels: vi.fn().mockResolvedValue(['gpt-4o-mini', 'gpt-4o', 'claude-3-5-sonnet', 'deepseek-chat']),
  },
}));


const mockAiSettings: AISettings = {
  apiKey: '',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  systemPrompt: 'Assistant prompt',
  enabled: true,
  autoAdjustIntervals: false,
};

describe('AIChat & formatChatTimestamp', () => {
  beforeEach(() => {
    StoreService.resetCache();
    vi.clearAllMocks();
  });

  describe('1. Timestamp formatter', () => {
    const fixedNow = new Date('2026-09-23T15:30:00Z');

    it('formats today timestamp as HH:mm in both ru and en', () => {
      const today = new Date(fixedNow.getFullYear(), fixedNow.getMonth(), fixedNow.getDate(), 19, 20);
      const iso = today.toISOString();

      expect(formatChatTimestamp(iso, 'ru', today)).toBe('19:20');
      expect(formatChatTimestamp(iso, 'en', today)).toBe('19:20');
    });

    it('formats yesterday timestamp as "вчера 19:20" and "yesterday 19:20"', () => {
      const yesterday = new Date(fixedNow.getFullYear(), fixedNow.getMonth(), fixedNow.getDate() - 1, 19, 20);
      const iso = yesterday.toISOString();

      expect(formatChatTimestamp(iso, 'ru', fixedNow)).toBe('вчера 19:20');
      expect(formatChatTimestamp(iso, 'en', fixedNow)).toBe('yesterday 19:20');
    });

    it('formats older timestamps with short date and time', () => {
      const older = new Date(fixedNow.getFullYear(), 8, 15, 14, 5); // 15 Sep 2026
      const iso = older.toISOString();

      const ruFormatted = formatChatTimestamp(iso, 'ru', fixedNow);
      const enFormatted = formatChatTimestamp(iso, 'en', fixedNow);

      expect(ruFormatted).toContain('15 сен');
      expect(ruFormatted).toContain('14:05');

      expect(enFormatted).toContain('Sep 15');
      expect(enFormatted).toContain('14:05');
    });

    it('renders exact raw value in title and dateTime attributes in DOM', () => {
      const exactRaw = '2026-09-22T07:53:50.092992200+00:00';
      const messages: ChatMessage[] = [
        {
          id: 'm1',
          sender: 'user',
          text: 'Сообщение с детальным таймстемпом',
          timestamp: exactRaw,
          sessionId: 'default',
        },
      ];

      render(
        <AIChat
          aiSettings={mockAiSettings}
          messages={messages}
          onSendMessage={vi.fn()}
        />,
      );

      const timeEl = screen.getByTitle(exactRaw);
      expect(timeEl).toBeDefined();
      expect(timeEl.getAttribute('dateTime')).toBe(exactRaw);
      expect(timeEl.textContent).not.toBe(exactRaw); // human formatted instead of raw
    });
  });

  describe('«Новый чат» and conversations split by sessions', () => {
    it('keeps unsent conversations selectable and clears only the selected draft', () => {
      render(<AIChat aiSettings={mockAiSettings} messages={[]} onSendMessage={vi.fn()} onResetChat={vi.fn()} initialSessionId="default" />);
      const input = screen.getByRole('textbox') as HTMLInputElement;
      fireEvent.change(input, { target: { value: 'первый' } });
      fireEvent.click(screen.getByTestId('new-chat-button'));
      expect(input.value).toBe('');
      fireEvent.change(input, { target: { value: 'второй' } });
      const second = screen.getAllByTestId(/^chat-sidebar-item-session_/)[0];
      fireEvent.click(screen.getByTestId('chat-sidebar-item-default'));
      expect(input.value).toBe('первый');
      fireEvent.click(screen.getByTestId('clear-chat-button'));
      expect(input.value).toBe('');
      fireEvent.click(second);
      expect(input.value).toBe('второй');
      fireEvent.click(screen.getByTestId(/^chat-sidebar-delete-session_/));
      expect(input.value).toBe('');
      expect(second.isConnected).toBe(false);
    });

    it('keeps a late proposal in the conversation that requested it', async () => {
      const request = Promise.withResolvers<AIActionPlan>();
      const compile = vi.spyOn(AICompilerService, 'compileIntent').mockReturnValueOnce(request.promise);
      const send = vi.fn();
      try {
        render(<AIChat aiSettings={mockAiSettings} messages={[]} onSendMessage={send} initialSessionId="default" />);
        const input = screen.getByRole('textbox') as HTMLInputElement;
        fireEvent.change(input, { target: { value: 'Будильник на 08:00' } });
        fireEvent.submit(input.form!);
        fireEvent.click(screen.getByTestId('new-chat-button'));
        expect(input.disabled).toBe(false);
        fireEvent.change(input, { target: { value: 'другая задача' } });
        request.resolve({ action: 'create_alarms', alarms: [{ time: '08:00', label: 'Утро' }] } as AIActionPlan);
        await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
        expect(screen.queryByTestId('ai-plan-preview')).toBeNull();
        expect(input.value).toBe('другая задача');
        fireEvent.click(screen.getByTestId('chat-sidebar-item-default'));
        expect(screen.getByTestId('ai-plan-preview')).toBeDefined();
        expect(input.value).toBe('');
        fireEvent.click(screen.getByTestId('ai-plan-cancel'));
        expect(send.mock.calls.every(([msg]) => msg.sessionId === 'default')).toBe(true);
      } finally {
        compile.mockRestore();
      }
    });
    it('«Новый чат» starts an empty conversation while previous remains reachable', async () => {
      const messages: ChatMessage[] = [
        {
          id: 'msg1',
          sender: 'user',
          text: 'Первый вопрос в основном чате',
          timestamp: '2026-09-23T10:00:00Z',
          sessionId: 'default',
        },
        {
          id: 'msg2',
          sender: 'assistant',
          text: 'Ответ на первый вопрос',
          timestamp: '2026-09-23T10:00:05Z',
          sessionId: 'default',
        },
      ];

      render(
        <AIChat
          aiSettings={mockAiSettings}
          messages={messages}
          onSendMessage={vi.fn()}
          initialSessionId="default"
        />,
      );

      // Initial conversation messages visible
      expect(screen.getByText('Ответ на первый вопрос')).toBeDefined();
      expect(screen.getAllByText('Первый вопрос в основном чате').length).toBeGreaterThanOrEqual(1);

      // Click «Новый чат»
      const newChatBtn = screen.getByTestId('new-chat-button');
      fireEvent.click(newChatBtn);

      // Messages from previous chat are no longer in the main thread (sidebar keeps the title)
      expect(screen.queryByText('Ответ на первый вопрос')).toBeNull();
      expect(screen.getByTestId('chat-sidebar-item-default').textContent).toContain('Первый вопрос в основном чате');

      // Previous session is listed in the sidebar with title derived from its first user message
      const prevSessionItem = screen.getByTestId('chat-sidebar-item-default');
      expect(prevSessionItem).toBeDefined();
      expect(prevSessionItem.textContent).toContain('Первый вопрос в основном чате');

      // Click to switch back to the previous session
      fireEvent.click(prevSessionItem);

      // Messages from previous chat are restored and visible
      expect(screen.getByText('Ответ на первый вопрос')).toBeDefined();
      expect(screen.getAllByText('Первый вопрос в основном чате').length).toBeGreaterThanOrEqual(1);
    });

    it('«Очистить» clears only the current conversation', () => {
      const onResetChat = vi.fn();
      render(
        <AIChat
          aiSettings={mockAiSettings}
          messages={[]}
          onSendMessage={vi.fn()}
          onResetChat={onResetChat}
          initialSessionId="session_test"
        />,
      );

      const clearBtn = screen.getByTestId('clear-chat-button');
      fireEvent.click(clearBtn);

      expect(onResetChat).toHaveBeenCalledWith('session_test');
    });
  });

  describe('Model picker in the chat', () => {
    it('shows active model and lists provider models', async () => {
      render(
        <AIChat
          aiSettings={mockAiSettings}
          messages={[]}
          onSendMessage={vi.fn()}
        />,
      );

      const pickerBtn = screen.getByTestId('chat-model-picker-button');
      expect(pickerBtn.textContent).toContain('gpt-4o-mini');

      fireEvent.click(pickerBtn);

      // Check dropdown options
      const optClaude = await screen.findByTestId('model-option-claude-3-5-sonnet');
      expect(optClaude).toBeDefined();
    });

    it('picking a model updates active model and persists to tempo_ai_model', async () => {
      const onUpdateAISettings = vi.fn();
      render(
        <AIChat
          aiSettings={mockAiSettings}
          onUpdateAISettings={onUpdateAISettings}
          messages={[]}
          onSendMessage={vi.fn()}
        />,
      );

      const pickerBtn = screen.getByTestId('chat-model-picker-button');
      fireEvent.click(pickerBtn);

      const optGpt4 = await screen.findByTestId('model-option-gpt-4o');
      fireEvent.click(optGpt4);

      await waitFor(() => {
        expect(screen.getByTestId('chat-model-picker-button').textContent).toContain('gpt-4o');
        expect(StoreService.getPreference('tempo_ai_model', '')).toBe('gpt-4o');
        expect(onUpdateAISettings).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-4o' }));
      });
    });

    it('allows entering and persisting custom free-text model', async () => {
      render(
        <AIChat
          aiSettings={mockAiSettings}
          messages={[]}
          onSendMessage={vi.fn()}
        />,
      );

      fireEvent.click(screen.getByTestId('chat-model-picker-button'));

      const customInput = screen.getByTestId('chat-custom-model-input');
      const applyBtn = screen.getByTestId('chat-custom-model-apply');

      fireEvent.change(customInput, { target: { value: 'my-custom-ollama-model' } });
      fireEvent.click(applyBtn);

      await waitFor(() => {
        expect(screen.getByTestId('chat-model-picker-button').textContent).toContain('my-custom-ollama-model');
        expect(StoreService.getPreference('tempo_ai_model', '')).toBe('my-custom-ollama-model');
      });
    });
  });

  describe('5. Send button and chatNeedKey when no API key configured', () => {
    it('accepts a local timer command through the send button without a remote key', () => {
      const setTimer = vi.fn();
      render(<AIChat aiSettings={mockAiSettings} messages={[]} onSendMessage={vi.fn()} onSetTimerMinutes={setTimer} />);
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Таймер на 17 минут' } });
      fireEvent.click(screen.getByRole('button', { name: /Отправить сообщение|Send message/i }));
      expect(setTimer).toHaveBeenCalledWith(17);
    });

    it('shows chatNeedKey and its link when there is no key, and send button is disabled', () => {
      const onOpenSettings = vi.fn();
      render(
        <AIChat
          aiSettings={{ ...mockAiSettings, apiKey: '' }}
          messages={[]}
          onSendMessage={vi.fn()}
          onOpenAISettings={onOpenSettings}
        />,
      );

      const sendBtn = screen.getByRole('button', { name: /Отправить сообщение|Send message/i });
      expect(sendBtn.hasAttribute('disabled')).toBe(true);

      const needKeyElem = screen.getByTestId('chat-need-key');
      expect(needKeyElem).toBeDefined();
      expect(needKeyElem.textContent).toContain('Настройки → ИИ');

      const settingsLink = screen.getByTestId('chat-settings-link');
      fireEvent.click(settingsLink);
      expect(onOpenSettings).toHaveBeenCalledTimes(1);
    });
  });

  describe('6. Message legibility, accent styling and layout contract', () => {
    it('renders user message on dark elevated surface with accent border and legible foreground text', () => {
      const messages: ChatMessage[] = [
        {
          id: 'u1',
          sender: 'user',
          text: 'Сообщение пользователя',
          timestamp: '2026-09-23T10:00:00Z',
          sessionId: 'default',
        },
      ];

      const { container } = render(
        <AIChat
          aiSettings={mockAiSettings}
          messages={messages}
          onSendMessage={vi.fn()}
        />,
      );

      expect(screen.queryByTestId('chat-resize-handle-left')).toBeNull();

      const bubbleText = container.querySelector('.whitespace-pre-wrap');
      const bubble = bubbleText?.parentElement;
      expect(bubble?.className).toContain('bg-[var(--elevated)]');
      expect(bubble?.className).toContain('border-[var(--accent)]/35');
      expect(bubble?.className).toContain('text-[var(--text)]');
      expect(bubble?.className).not.toContain('bg-[var(--accent)] text-white');

      const sendBtn = container.querySelector('button[type="submit"]');
      expect(sendBtn?.className).toContain('text-[var(--accent-fg)]');
    });
  });
});

