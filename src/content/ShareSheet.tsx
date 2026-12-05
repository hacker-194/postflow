/**
 * Share Sheet React Component
 * Main UI for selecting groups, adding captions, and sharing
 */

import React, { useState, useEffect, useCallback } from 'react';
import type { PostPreview, ShareSettings, GroupList } from '../shared/types';
import { DEFAULT_SHARE_SETTINGS } from '../shared/constants';

interface ShareSheetProps {
  preview: PostPreview;
  groupLists: GroupList[];
  onClose: () => void;
  onShare: (
    preview: PostPreview,
    groups: Array<{ id: string; name: string }>,
    settings: ShareSettings
  ) => Promise<void>;
  onSchedule: (
    preview: PostPreview,
    groups: Array<{ id: string; name: string }>,
    settings: ShareSettings,
    scheduledAt: number
  ) => Promise<void>;
}

export function ShareSheet({ preview, groupLists, onClose, onShare, onSchedule }: ShareSheetProps) {
  const [caption, setCaption] = useState('');
  const [safetyLevel, setSafetyLevel] = useState<ShareSettings['safetyLevel']>(
    DEFAULT_SHARE_SETTINGS.safetyLevel
  );
  const [overnightPause, setOvernightPause] = useState(DEFAULT_SHARE_SETTINGS.overnightPause);
  const [overnightStart, setOvernightStart] = useState(DEFAULT_SHARE_SETTINGS.overnightStart);
  const [overnightEnd, setOvernightEnd] = useState(DEFAULT_SHARE_SETTINGS.overnightEnd);
  const [maxPostsPerDay, setMaxPostsPerDay] = useState(DEFAULT_SHARE_SETTINGS.maxPostsPerDay);
  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  const [selectedGroups, setSelectedGroups] = useState<Array<{ id: string; name: string }>>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [groupsForList, setGroupsForList] = useState<Array<{ id: string; name: string }>>([]);
  const [scheduleMode, setScheduleMode] = useState(false);
  const [scheduleDateTime, setScheduleDateTime] = useState(() => {
    const date = new Date(Date.now() + 10 * 60 * 1000);
    date.setSeconds(0, 0);
    return toLocalDateTimeInputValue(date);
  });
  const [isSharing, setIsSharing] = useState(false);
  const [actionError, setActionError] = useState('');

  // Must be declared before the effect below: referencing it in that effect's
  // dependency array would hit the temporal dead zone and crash the sheet.
  const loadGroupsForList = useCallback(async (listId: string) => {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'GET_GROUPS_FOR_LIST', listId });
      const groups: Array<{ id: string; name: string; platform?: string }> = response?.data ?? [];
      setGroupsForList(
        groups
          .filter(group => group.platform === 'facebook')
          .map(group => ({ id: group.id, name: group.name }))
      );
    } catch (error) {
      console.error('Failed to load groups:', error);
      setGroupsForList([]);
    }
  }, []);

  // Load groups when list selection changes. With no lists yet, fall back to every
  // synced group so sharing works straight after a sync instead of showing an empty box.
  useEffect(() => {
    if (selectedListId) {
      loadGroupsForList(selectedListId);
      return;
    }
    let cancelled = false;
    chrome.runtime
      .sendMessage({ type: 'GET_ALL_GROUPS' })
      .then(
        (
          response: { data?: Array<{ id: string; name: string; platform?: string }> } | undefined
        ) => {
          if (cancelled) return;
          setGroupsForList(
            (response?.data ?? [])
              .filter(group => group.platform === 'facebook')
              .map(group => ({ id: group.id, name: group.name }))
          );
        }
      )
      .catch(() => {
        if (!cancelled) setGroupsForList([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedListId, loadGroupsForList]);

  // Auto-select first list on mount
  useEffect(() => {
    const facebookLists = groupLists.filter(list => list.platform === 'facebook');
    if (facebookLists.length > 0 && !selectedListId) {
      const firstList = facebookLists[0];
      if (firstList) setSelectedListId(firstList.id);
    }
  }, [groupLists, selectedListId]);

  const handleListSelect = useCallback((listId: string) => {
    setSelectedListId(listId);
  }, []);

  const handleGroupToggle = useCallback((group: { id: string; name: string }) => {
    setSelectedGroups(prev => {
      const exists = prev.some(g => g.id === group.id);
      if (exists) {
        return prev.filter(g => g.id !== group.id);
      }
      return [...prev, group];
    });
  }, []);

  const handleSearch = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(e.target.value);
  }, []);

  const filteredGroups = groupsForList.filter(g =>
    g.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const collectSettings = useCallback(
    (): ShareSettings => ({
      mode: 'share_original',
      caption,
      firstComment: '',
      useSpintax: caption.includes('{') && caption.includes('|'),
      delayBetweenGroups:
        safetyLevel === 'fast' ? 30000 : safetyLevel === 'balanced' ? 60000 : 120000,
      safetyLevel,
      overnightPause,
      overnightStart,
      overnightEnd,
      maxPostsPerDay,
    }),
    [caption, safetyLevel, overnightPause, overnightStart, overnightEnd, maxPostsPerDay]
  );

  const handleShareClick = useCallback(async () => {
    if (selectedGroups.length === 0) {
      setActionError('Select at least one group to continue.');
      return;
    }
    setIsSharing(true);
    setActionError('');
    const settings = collectSettings();
    try {
      await onShare(preview, selectedGroups, settings);
      onClose();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not start sharing.');
    } finally {
      setIsSharing(false);
    }
  }, [selectedGroups, collectSettings, preview, onShare, onClose]);

  const handleScheduleClick = useCallback(async () => {
    if (selectedGroups.length === 0) {
      setActionError('Select at least one group to continue.');
      return;
    }
    const scheduledAt = new Date(scheduleDateTime).getTime();
    if (!Number.isFinite(scheduledAt) || scheduledAt < Date.now() + 5000) {
      setActionError('Choose a schedule time in the future.');
      return;
    }

    setIsSharing(true);
    setActionError('');
    try {
      const settings = collectSettings();
      await onSchedule(preview, selectedGroups, settings, scheduledAt);
      onClose();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not schedule sharing.');
    } finally {
      setIsSharing(false);
    }
  }, [selectedGroups, collectSettings, preview, onSchedule, onClose, scheduleDateTime]);

  const facebookLists = groupLists.filter(list => list.platform === 'facebook');

  // Render post preview
  const renderPreview = () => (
    <div className="fgp-preview">
      <div className="fgp-preview-header">
        <img
          src={
            preview.authorProfileUrl ||
            'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#ddd"/></svg>'
          }
          alt=""
          className="fgp-preview-avatar"
        />
        <div>
          <div className="fgp-preview-author">{preview.authorName}</div>
          <div className="fgp-preview-meta">Original post</div>
        </div>
      </div>
      {preview.text && (
        <div className="fgp-preview-text">
          {preview.text.slice(0, 300)}
          {preview.text.length > 300 ? '...' : ''}
        </div>
      )}
      {preview.images.length > 0 && (
        <div className="fgp-preview-images">
          {preview.images.slice(0, 4).map((img, idx) => (
            <img key={idx} src={img} alt="" className="fgp-preview-image" />
          ))}
          {preview.images.length > 4 && (
            <div className="fgp-preview-more">+{preview.images.length - 4}</div>
          )}
        </div>
      )}
      {preview.videoUrl && (
        <div className="fgp-preview-video">🎬 {preview.isReel ? 'Reel' : 'Video'} attached</div>
      )}
    </div>
  );

  // Render caption input
  const renderCaption = () => (
    <div className="fgp-caption-section">
      <label className="fgp-section-label" htmlFor="fgp-caption">
        Add a caption <span className="fgp-optional">(optional)</span>
      </label>
      <textarea
        id="fgp-caption"
        className="fgp-textarea"
        placeholder="Add a note for your groups..."
        value={caption}
        onChange={e => setCaption(e.target.value)}
      />
      {caption.includes('{') && caption.includes('|') && (
        <span className="fgp-help-text">A different variation will be chosen for each group.</span>
      )}
    </div>
  );

  // Render group selector
  const renderGroupSelector = () => (
    <div style={{ marginBottom: '20px' }}>
      <div className="fgp-group-selector-header">
        <label className="fgp-section-label" style={{ marginBottom: 0 }}>
          Choose groups
        </label>
        <span className="fgp-group-count">
          {selectedGroups.length} selected
          {filteredGroups.length > 0 && (
            <>
              {' · '}
              <button
                type="button"
                className="fgp-text-button"
                onClick={() => {
                  setSelectedGroups(selected =>
                    Array.from(
                      new Map(
                        [...selected, ...filteredGroups].map(group => [group.id, group])
                      ).values()
                    )
                  );
                }}
              >
                Select all
              </button>
            </>
          )}
          {selectedGroups.length > 0 && (
            <>
              {' · '}
              <button
                type="button"
                className="fgp-text-button"
                onClick={() => setSelectedGroups([])}
              >
                Clear
              </button>
            </>
          )}
        </span>
      </div>
      <div className="fgp-group-lists">
        {facebookLists.map(list => (
          <button
            key={list.id}
            className={`fgp-list-btn ${selectedListId === list.id ? 'fgp-active' : ''}`}
            onClick={() => handleListSelect(list.id)}
            aria-pressed={selectedListId === list.id}
            style={{
              borderColor: list.color,
              color: selectedListId === list.id ? 'white' : list.color,
              background: selectedListId === list.id ? list.color : 'white',
            }}
          >
            {list.name} ({list.groupIds.length})
          </button>
        ))}
      </div>
      <input
        type="text"
        className="fgp-search-input"
        placeholder="Search groups..."
        value={searchQuery}
        onChange={handleSearch}
      />
      <div className="fgp-group-list">
        {filteredGroups.length === 0 ? (
          <div style={{ padding: '20px', textAlign: 'center', color: '#65676b' }}>
            {groupsForList.length === 0 ? (
              <>
                <p>No Facebook groups found yet.</p>
                <button
                  type="button"
                  className="fgp-secondary-btn fgp-empty-action"
                  onClick={() => chrome.runtime.openOptionsPage()}
                >
                  Manage and sync groups
                </button>
              </>
            ) : (
              'No groups match your search.'
            )}
          </div>
        ) : (
          filteredGroups.map(group => (
            <label key={group.id} className="fgp-group-item">
              <input
                type="checkbox"
                className="fgp-checkbox"
                checked={selectedGroups.some(g => g.id === group.id)}
                onChange={() => handleGroupToggle(group)}
              />
              <span className="fgp-group-name">{group.name}</span>
            </label>
          ))
        )}
      </div>
    </div>
  );

  const renderScheduleTime = () => (
    <div className="fgp-setting-group" style={{ marginBottom: '20px' }}>
      <label className="fgp-setting-label" htmlFor="fgp-schedule-datetime">
        Schedule for
      </label>
      <input
        id="fgp-schedule-datetime"
        className="fgp-time-input"
        type="datetime-local"
        min={toLocalDateTimeInputValue(new Date(Date.now() + 5000))}
        value={scheduleDateTime}
        onChange={event => setScheduleDateTime(event.target.value)}
      />
      <span style={{ color: '#65676b', fontSize: '13px' }}>
        The scheduler checks every minute, so sharing may start up to a minute late. Each group
        needs your confirmation and brings Facebook to the foreground.
      </span>
    </div>
  );

  const renderAdvancedSettings = () => (
    <div className="fgp-advanced">
      <details className="fgp-details">
        <summary className="fgp-summary">More options</summary>
        <div className="fgp-settings-grid">
          <div className="fgp-setting-group">
            <label className="fgp-setting-label">Safety Level</label>
            <div className="fgp-safety-options">
              <label className={`fgp-safety-option ${safetyLevel === 'fast' ? 'fgp-active' : ''}`}>
                <input
                  type="radio"
                  name="fgp-safety"
                  value="fast"
                  checked={safetyLevel === 'fast'}
                  onChange={() => setSafetyLevel('fast')}
                />
                Fast
              </label>
              <label
                className={`fgp-safety-option ${safetyLevel === 'balanced' ? 'fgp-active' : ''}`}
              >
                <input
                  type="radio"
                  name="fgp-safety"
                  value="balanced"
                  checked={safetyLevel === 'balanced'}
                  onChange={() => setSafetyLevel('balanced')}
                />
                Balanced
              </label>
              <label className={`fgp-safety-option ${safetyLevel === 'safe' ? 'fgp-active' : ''}`}>
                <input
                  type="radio"
                  name="fgp-safety"
                  value="safe"
                  checked={safetyLevel === 'safe'}
                  onChange={() => setSafetyLevel('safe')}
                />
                Safe
              </label>
            </div>
          </div>
          <div className="fgp-setting-group">
            <label className="fgp-setting-label">Overnight Pause</label>
            <div className="fgp-checkbox-row">
              <label className="fgp-checkbox-label">
                <input
                  type="checkbox"
                  className="fgp-checkbox"
                  checked={overnightPause}
                  onChange={e => setOvernightPause(e.target.checked)}
                />
                Enable
              </label>
              <span style={{ color: '#65676b', fontSize: '13px' }}>From</span>
              <input
                type="time"
                className="fgp-time-input"
                value={overnightStart}
                onChange={e => setOvernightStart(e.target.value)}
              />
              <span style={{ color: '#65676b', fontSize: '13px' }}>to</span>
              <input
                type="time"
                className="fgp-time-input"
                value={overnightEnd}
                onChange={e => setOvernightEnd(e.target.value)}
              />
            </div>
          </div>
          <div className="fgp-setting-group">
            <label className="fgp-setting-label">Daily Limit</label>
            <input
              type="number"
              className="fgp-number-input"
              value={maxPostsPerDay}
              min="1"
              max="500"
              onChange={e =>
                setMaxPostsPerDay(parseInt(e.target.value) || DEFAULT_SHARE_SETTINGS.maxPostsPerDay)
              }
            />
          </div>
        </div>
      </details>
    </div>
  );

  return (
    <div className="fgp-overlay" onClick={onClose}>
      <div className="fgp-sheet" onClick={e => e.stopPropagation()}>
        <div className="fgp-header">
          <h2>Share to Groups</h2>
          <button className="fgp-close-btn" onClick={onClose}>
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
        <div className="fgp-content">
          {renderPreview()}
          {renderCaption()}
          {renderGroupSelector()}
          {renderAdvancedSettings()}
          {scheduleMode && renderScheduleTime()}
          {actionError && (
            <div className="fgp-action-error" role="alert">
              {actionError}
            </div>
          )}
        </div>
        <div className="fgp-action-note">
          Facebook will ask you to confirm each group before posting.
        </div>
        <div className="fgp-footer">
          <button
            type="button"
            className="fgp-text-button"
            onClick={() => {
              setScheduleMode(value => !value);
              setActionError('');
            }}
            aria-expanded={scheduleMode}
          >
            {scheduleMode ? 'Share now instead' : 'Schedule for later'}
          </button>
          <button
            className="fgp-btn fgp-share-btn"
            onClick={scheduleMode ? handleScheduleClick : handleShareClick}
            disabled={isSharing || selectedGroups.length === 0}
          >
            {isSharing ? 'Starting...' : scheduleMode ? 'Schedule share' : 'Share now'}
          </button>
        </div>
      </div>
    </div>
  );
}

function toLocalDateTimeInputValue(date: Date): string {
  const rounded = new Date(date);
  if (rounded.getSeconds() || rounded.getMilliseconds()) {
    rounded.setMinutes(rounded.getMinutes() + 1, 0, 0);
  }
  return new Date(rounded.getTime() - rounded.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}
