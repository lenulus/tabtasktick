/**
 * @file ruleTemplates - Rules that the user can add as they are
 *
 * @description
 * The templates on the page "Rules Engine", and the rules that the health report on the overview
 * suggests. Names and descriptions are in the language of the user.
 *
 * An installed rule keeps the ID of its template as `originalSampleId`. Do not change the IDs.
 *
 * @module services/utils/ruleTemplates
 *
 * @architecture
 * - Layer: Utility (pure function, output depends only on the language)
 * - Dependencies: i18n, conditionFormatter
 * - Used By: healthReport, dashboard/modules/views/rules.js
 */

import { getCategoryLabel } from './conditionFormatter.js';
import { t } from './i18n.js';

/** How many tabs the template "Keep at most 100 tabs" allows */
export const DEFAULT_TAB_LIMIT = 100;

const isUnusedFor = value => ({ subject: 'last_access', operator: 'gt', value });
const isOnSite = value => ({ subject: 'domain', operator: 'contains', value });
const NOT_ACTIVE = { subject: 'active', operator: 'is', value: false };

/**
 * All templates. They are switched off, and say nothing about pinned tabs and groups: when one is
 * added, the background takes that from the settings (see `addRule`).
 *
 * @param {Object} [options]
 * @param {number} [options.tabLimit] - How many tabs "Keep at most ... tabs" allows
 * @returns {Object[]} Rules with a `description`, and with the ID of the template as `id`
 */
export function getRuleTemplates({ tabLimit = DEFAULT_TAB_LIMIT } = {}) {
  return [
    {
      id: 'sample_1',
      name: t('ruleTemplate_duplicates_name'),
      description: t('ruleTemplate_duplicates_text'),
      when: { all: [{ subject: 'duplicate', operator: 'is', value: true }] },
      then: [{ type: 'close-duplicates', keep: 'oldest', scope: 'global' }],
      trigger: { type: 'immediate' }
    },
    {
      id: 'sample_2',
      name: t('ruleTemplate_windowDuplicates_name'),
      description: t('ruleTemplate_windowDuplicates_text'),
      when: { all: [{ subject: 'duplicate', operator: 'is', value: true }] },
      then: [{ type: 'close-duplicates', keep: 'newest', scope: 'per-window' }],
      trigger: { type: 'immediate' }
    },
    {
      id: 'limit_tabs',
      name: t('ruleTemplate_tabLimit_name', String(tabLimit)),
      description: t('ruleTemplate_tabLimit_text', String(tabLimit)),
      when: { all: [] }, // Every tab
      then: [{ type: 'close' }],
      tabLimit: { count: tabLimit, scope: 'all', onlyAsNeeded: true },
      trigger: { type: 'immediate' }
    },
    {
      id: 'close_unused',
      name: t('ruleTemplate_oldTabs_name'),
      description: t('ruleTemplate_oldTabs_text'),
      when: { all: [isUnusedFor('30d')] },
      then: [{ type: 'close' }],
      trigger: { type: 'repeat', repeat_every: '1h' }
    },
    {
      id: 'close_meetings',
      name: t('ruleTemplate_meetings_name'),
      description: t('ruleTemplate_meetings_text'),
      when: {
        any: [
          { all: [{ subject: 'meeting', operator: 'eq', value: 'app' }, isUnusedFor('10m')] },
          // Chrome does not say whether a call is going on. A tab that was only not used for
          // an hour can be in one, as the user works in other tabs meanwhile. Few calls are silent that long
          { all: [{ subject: 'meeting', operator: 'eq', value: 'browser' }, isUnusedFor('1h'), { subject: 'last_sound', operator: 'gt', value: '1h' }] }
        ]
      },
      then: [{ type: 'close' }],
      trigger: { type: 'repeat', repeat_every: '5m' }
    },
    {
      id: 'close_ai_chats',
      name: t('ruleTemplate_oldAiChats_name'),
      description: t('ruleTemplate_oldAiChats_text'),
      when: { all: [{ subject: 'category', operator: 'in', value: ['ai'] }, isUnusedFor('7d')] },
      then: [{ type: 'close' }],
      trigger: { type: 'repeat', repeat_every: '1h' }
    },
    {
      id: 'close_media',
      name: t('ruleTemplate_media_name'),
      description: t('ruleTemplate_media_text'),
      when: {
        all: [
          { subject: 'time_playing', operator: 'gt', value: '1m' },
          { subject: 'last_sound', operator: 'gt', value: '1d' },
          isUnusedFor('1d')
        ]
      },
      then: [{ type: 'close' }],
      trigger: { type: 'repeat', repeat_every: '1h' }
    },
    {
      id: 'sample_6',
      name: t('ruleTemplate_social_name'),
      description: t('ruleTemplate_social_text'),
      when: { all: [{ subject: 'category', operator: 'in', value: ['social'] }, isUnusedFor('60m'), NOT_ACTIVE] },
      then: [{ type: 'close' }],
      trigger: { type: 'repeat', repeat_every: '15m' }
    },
    {
      id: 'sample_5',
      name: t('ruleTemplate_chromePages_name'),
      description: t('ruleTemplate_chromePages_text'),
      when: {
        all: [
          { subject: 'url', operator: 'regex', value: '^chrome://(extensions|downloads|settings|flags|history|bookmarks|newtab)' },
          isUnusedFor('30m'),
          NOT_ACTIVE
        ]
      },
      then: [{ type: 'close' }],
      trigger: { type: 'repeat', repeat_every: '15m' }
    },
    {
      id: 'sample_3',
      name: t('ruleTemplate_domainGroups_name'),
      description: t('ruleTemplate_domainGroups_text'),
      when: { all: [{ subject: 'domainCount', operator: 'gte', value: 3 }] },
      then: [{ type: 'group', group_by: 'domain' }],
      trigger: { type: 'immediate' }
    },
    {
      id: 'group_ai_chats',
      name: t('ruleTemplate_aiGroup_name'),
      description: t('ruleTemplate_aiGroup_text'),
      when: { all: [{ subject: 'category', operator: 'in', value: ['ai'] }] },
      then: [{ type: 'group', name: getCategoryLabel('ai') }],
      trigger: { type: 'immediate' }
    },
    {
      id: 'sample_7',
      name: t('ruleTemplate_shoppingGroup_name'),
      description: t('ruleTemplate_shoppingGroup_text'),
      when: { all: [{ subject: 'category', operator: 'in', value: ['shopping'] }] },
      then: [{ type: 'group', name: getCategoryLabel('shopping') }],
      trigger: { type: 'immediate' }
    },
    {
      id: 'snooze_articles',
      name: t('ruleTemplate_articlesWeekend_name'),
      description: t('ruleTemplate_articlesWeekend_text'),
      when: {
        all: [
          {
            any: [
              { subject: 'category', operator: 'in', value: ['news'] },
              isOnSite('medium.com'), isOnSite('substack.com'), isOnSite('dev.to')
            ]
          },
          isUnusedFor('7d')
        ]
      },
      then: [{ type: 'snooze', until: 'weekend' }],
      trigger: { type: 'repeat', repeat_every: '1h' }
    },
    {
      id: 'sample_4',
      name: t('ruleTemplate_articles_name'),
      description: t('ruleTemplate_articles_text'),
      when: {
        all: [
          { any: [isOnSite('medium.com'), isOnSite('dev.to'), isOnSite('news.ycombinator.com'), isOnSite('reddit.com')] },
          isUnusedFor('30m'),
          NOT_ACTIVE
        ]
      },
      then: [{ type: 'snooze', for: '24h' }],
      trigger: { type: 'repeat', repeat_every: '15m' }
    },
    {
      id: 'suspend_unused',
      name: t('ruleTemplate_unused_name'),
      description: t('ruleTemplate_unused_text'),
      when: { all: [isUnusedFor('1d')] },
      then: [{ type: 'suspend' }],
      trigger: { type: 'repeat', repeat_every: '30m' }
    },
    {
      id: 'sample_8',
      name: t('ruleTemplate_video_name'),
      description: t('ruleTemplate_video_text'),
      when: {
        all: [
          { any: [isOnSite('youtube.com'), isOnSite('netflix.com'), isOnSite('twitch.tv'), isOnSite('spotify.com')] },
          isUnusedFor('30m'),
          NOT_ACTIVE
        ]
      },
      then: [{ type: 'suspend' }],
      trigger: { type: 'repeat', repeat_every: '30m' }
    }
  ].map(template => ({ ...template, enabled: false }));
}
