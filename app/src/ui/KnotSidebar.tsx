import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Bookmark,
  ExternalLink,
  FilterX,
  FolderPlus,
  Pencil,
  RefreshCw,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react'
import { parse } from '../math/braid.ts'
import { desktopBridge } from '../platform/desktopBridge.ts'
import {
  createGroup,
  deleteGroup,
  emptyLibraryStore,
  isFavorite,
  MAX_GROUP_NAME_LENGTH,
  readLibraryStore,
  renameGroup,
  toggleFavorite,
  toggleGroupMember,
  type LibraryResult,
  type LibraryStore,
} from './favorites.ts'
import {
  CATALOG_ITEMS,
  countActiveFacets,
  DEFAULT_KNOT_FILTER,
  filterKnotCatalog,
  type BraidClassFilter,
  type CollectionFilter,
  type CrossingsFilter,
  type GenusFilter,
  type KnotCatalogItem,
  type KnotFilterState,
  type StrandsFilter,
  type TopologyFilter,
} from './knotFilter.ts'
import {
  createKnotInfoController,
  getInitialKnotInfo,
  getOfflineKnotInfo,
  type KnotInfoRecord,
} from './knotInfo.ts'
import { MathFormula, polyToLatex } from './MathFormula.tsx'

export type KnotSidebarProps = {
  open: boolean
  onClose?: () => void
  activeKey: string
  activeKnotInfoId: string | null
  activeWord: string
  activeLabel: string
  lang: 'en' | 'zh'
  onSelectKnot: (item: KnotCatalogItem) => void
  onStorageError?: () => void
}

function collectionKey(c: CollectionFilter): string {
  return typeof c === 'object' ? `group:${c.groupId}` : c
}

function parseCollectionKey(value: string): CollectionFilter {
  if (value.startsWith('group:')) {
    return { groupId: value.slice(6) }
  }
  if (value === 'presets' || value === 'prime' || value === 'favorites') {
    return value
  }
  return 'all'
}

export function KnotSidebar({
  open,
  onClose,
  activeKey,
  activeKnotInfoId,
  activeWord,
  activeLabel,
  lang,
  onSelectKnot,
  onStorageError,
}: KnotSidebarProps) {
  const t = (en: string, zh: string) => (lang === 'zh' ? zh : en)

  const [filter, setFilter] = useState<KnotFilterState>(DEFAULT_KNOT_FILTER)
  const [library, setLibrary] = useState<LibraryStore>(emptyLibraryStore)
  const [storageWarning, setStorageWarning] = useState<string | null>(null)
  const [managingGroups, setManagingGroups] = useState(false)
  const [newGroupName, setNewGroupName] = useState('')
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null)
  const [editingGroupName, setEditingGroupName] = useState('')

  const [knotInfo, setKnotInfo] = useState<KnotInfoRecord | null>(() =>
    activeKnotInfoId ? getOfflineKnotInfo(activeKnotInfoId) : null,
  )
  const [syncing, setSyncing] = useState(false)
  const [syncNote, setSyncNote] = useState<string | null>(null)

  const controllerRef = useRef<ReturnType<typeof createKnotInfoController> | null>(null)
  if (!controllerRef.current) {
    controllerRef.current = createKnotInfoController()
  }

  // Hydrate persistent library on client mount (SSR-safe).
  useEffect(() => {
    const res = readLibraryStore()
    setLibrary(res.store)
    if (!res.persisted && res.error && res.error !== 'Storage unavailable.') {
      setStorageWarning(res.error)
      onStorageError?.()
    }
  }, [onStorageError])

  // Sync KnotInfo card when active knot changes.
  useEffect(() => {
    const controller = controllerRef.current!
    controller.setActiveKnot(activeKnotInfoId)
    setSyncing(false)
    setSyncNote(null)

    if (!activeKnotInfoId) {
      setKnotInfo(null)
      return
    }

    const initial = getInitialKnotInfo(activeKnotInfoId)
    setKnotInfo(initial)

    // Auto-sync in desktop mode if there is no fresh cached entry yet.
    if (desktopBridge.isDesktop && (!initial || initial.source !== 'cached')) {
      setSyncing(true)
      void controller.sync(activeKnotInfoId, result => {
        setSyncing(false)
        if (result.record) setKnotInfo(result.record)
        if (result.error && !result.fromNetwork) {
          setSyncNote(result.error)
        }
      })
    }
  }, [activeKnotInfoId])

  // Reset collection filter if the selected custom group was deleted.
  useEffect(() => {
    if (typeof filter.collection === 'object') {
      const targetId = filter.collection.groupId
      if (!library.groups.some(g => g.id === targetId)) {
        setFilter(prev => ({ ...prev, collection: 'all' }))
      }
    }
  }, [filter.collection, library.groups])

  const filteredItems = useMemo(
    () => filterKnotCatalog(CATALOG_ITEMS, filter, library),
    [filter, library],
  )

  const activeFilterCount = useMemo(() => countActiveFacets(filter), [filter])

  const localSummary = useMemo(() => {
    try {
      const parsed = parse(activeWord)
      return {
        strands: parsed.n,
        bands: parsed.bands.length,
        twists: parsed.twists,
        components: parsed.count,
        genus: parsed.genus,
      }
    } catch {
      return null
    }
  }, [activeWord])

  const applyLibraryResult = (res: LibraryResult) => {
    setLibrary(res.store)
    if (!res.persisted) {
      setStorageWarning(res.error ?? t('Could not save library changes.', '无法保存收藏与分组变更。'))
      onStorageError?.()
    } else {
      setStorageWarning(null)
    }
  }

  const handleToggleFavorite = (key: string) => {
    applyLibraryResult(toggleFavorite(key, library))
  }

  const handleCreateGroup = () => {
    const res = createGroup(newGroupName, library)
    applyLibraryResult(res)
    if (!res.error && res.group) {
      setNewGroupName('')
      setFilter(prev => ({ ...prev, collection: { groupId: res.group!.id } }))
    }
  }

  const handleSaveRename = (groupId: string) => {
    const res = renameGroup(groupId, editingGroupName, library)
    applyLibraryResult(res)
    if (!res.error) {
      setEditingGroupId(null)
      setEditingGroupName('')
    }
  }

  const handleDeleteGroup = (groupId: string) => {
    applyLibraryResult(deleteGroup(groupId, library))
    if (editingGroupId === groupId) {
      setEditingGroupId(null)
      setEditingGroupName('')
    }
  }

  const handleSyncKnotInfo = () => {
    if (!activeKnotInfoId || syncing) return
    setSyncing(true)
    setSyncNote(null)
    void controllerRef.current!.sync(
      activeKnotInfoId,
      result => {
        setSyncing(false)
        if (result.record) setKnotInfo(result.record)
        if (!result.fromNetwork) {
          if (!desktopBridge.isDesktop) {
            setSyncNote(
              t(
                'Web mode uses offline dataset. Desktop app supports live KnotInfo sync.',
                '网页版使用内置离线数据；桌面端支持实时同步 KnotInfo。',
              ),
            )
          } else if (result.error) {
            setSyncNote(result.error)
          }
        } else if (!result.persisted) {
          setSyncNote(t('Synced (cache full).', '已同步（本地缓存已满）。'))
        }
      },
      { force: true },
    )
  }

  const activeIsFavorite = activeKey ? isFavorite(library, activeKey) : false
  const selectedGroup =
    typeof filter.collection === 'object'
      ? library.groups.find(g => g.id === (filter.collection as { groupId: string }).groupId) ?? null
      : null

  const sourceLabel =
    knotInfo?.source === 'live'
      ? t('Live', '在线')
      : knotInfo?.source === 'cached'
        ? t('Cached', '已缓存')
        : t('Offline', '离线')

  return (
    <aside
      className="knot-sidebar"
      data-open={open}
      aria-label={t('Knot library & navigator', '纽结库与导航')}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
    >
      <div className="knot-sidebar-head">
        <div className="knot-sidebar-title">
          <h2>{t('Library', '纽结库')}</h2>
          <span className="knot-count" aria-live="polite">
            {filteredItems.length}/{CATALOG_ITEMS.length}
          </span>
        </div>
        <div className="knot-sidebar-head-actions">
          {activeKey && (
            <button
              type="button"
              className="icon"
              aria-pressed={activeIsFavorite}
              aria-label={
                activeIsFavorite
                  ? t('Remove active knot from favorites', '取消收藏当前纽结')
                  : t('Add active knot to favorites', '收藏当前纽结')
              }
              title={activeIsFavorite ? t('Unstar', '取消收藏') : t('Favorite', '收藏')}
              onClick={() => handleToggleFavorite(activeKey)}
            >
              <Star aria-hidden="true" fill={activeIsFavorite ? 'currentColor' : 'none'} />
            </button>
          )}
          {onClose && (
            <button
              type="button"
              className="icon knot-sidebar-close"
              aria-label={t('Close library sidebar', '关闭纽结导航栏')}
              title={t('Close', '关闭')}
              onClick={onClose}
            >
              <X aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="knot-sidebar-search">
        <label className="search">
          <Search aria-hidden="true" />
          <input
            type="search"
            aria-label={t('Search knots by name, ID, braid, or DT', '按名称、编号、辫词或 DT 码搜索')}
            value={filter.query}
            maxLength={120}
            placeholder={t('Search 3_1, Trefoil, AAA, DT…', '搜索 3_1、三叶结、AAA、DT…')}
            onChange={e => setFilter(prev => ({ ...prev, query: e.target.value }))}
          />
          {filter.query && (
            <button
              type="button"
              className="icon"
              aria-label={t('Clear search', '清空搜索')}
              onClick={() => setFilter(prev => ({ ...prev, query: '' }))}
            >
              <X aria-hidden="true" />
            </button>
          )}
        </label>
      </div>

      <div className="knot-sidebar-collections">
        <div className="knot-collection-row">
          <select
            aria-label={t('Collection or group', '集合与自定义分组')}
            value={collectionKey(filter.collection)}
            onChange={e => setFilter(prev => ({ ...prev, collection: parseCollectionKey(e.target.value) }))}
          >
            <option value="all">{t('All entries', '全部条目')} ({CATALOG_ITEMS.length})</option>
            <option value="presets">{t('Presets', '常用预设')} (18)</option>
            <option value="prime">{t('Prime knots', '素纽结')} (249)</option>
            <option value="favorites">
              ★ {t('Favorites', '收藏夹')} ({library.favorites.length})
            </option>
            {library.groups.map(g => (
              <option key={g.id} value={`group:${g.id}`}>
                {g.name} ({g.items.length})
              </option>
            ))}
          </select>
          <button
            type="button"
            className="icon"
            aria-expanded={managingGroups}
            aria-label={t('Manage groups', '管理分组')}
            title={t('Manage groups', '管理分组')}
            onClick={() => setManagingGroups(v => !v)}
          >
            <FolderPlus aria-hidden="true" />
          </button>
        </div>

        {managingGroups && (
          <div className="knot-group-manager">
            <form
              className="knot-group-create"
              onSubmit={e => {
                e.preventDefault()
                handleCreateGroup()
              }}
            >
              <input
                type="text"
                aria-label={t('New group name', '新建分组名称')}
                maxLength={MAX_GROUP_NAME_LENGTH}
                value={newGroupName}
                placeholder={t('New group name…', '输入新分组名称…')}
                onChange={e => setNewGroupName(e.target.value)}
              />
              <button type="submit" className="solid" disabled={!newGroupName.trim()}>
                {t('Add', '新建')}
              </button>
            </form>

            {selectedGroup && (
              <div className="knot-group-selected-actions">
                {editingGroupId === selectedGroup.id ? (
                  <form
                    className="knot-group-rename"
                    onSubmit={e => {
                      e.preventDefault()
                      handleSaveRename(selectedGroup.id)
                    }}
                  >
                    <input
                      type="text"
                      aria-label={t('Rename group', '重命名分组')}
                      maxLength={MAX_GROUP_NAME_LENGTH}
                      value={editingGroupName}
                      onChange={e => setEditingGroupName(e.target.value)}
                    />
                    <button type="submit" className="text" disabled={!editingGroupName.trim()}>
                      {t('Save', '保存')}
                    </button>
                    <button
                      type="button"
                      className="text"
                      onClick={() => {
                        setEditingGroupId(null)
                        setEditingGroupName('')
                      }}
                    >
                      {t('Cancel', '取消')}
                    </button>
                  </form>
                ) : (
                  <div className="knot-group-toolbar">
                    <span>{selectedGroup.name}</span>
                    <div>
                      <button
                        type="button"
                        className="icon"
                        aria-label={t('Rename selected group', '重命名当前分组')}
                        onClick={() => {
                          setEditingGroupId(selectedGroup.id)
                          setEditingGroupName(selectedGroup.name)
                        }}
                      >
                        <Pencil aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon"
                        aria-label={t('Delete selected group', '删除当前分组')}
                        onClick={() => handleDeleteGroup(selectedGroup.id)}
                      >
                        <Trash2 aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {library.groups.length > 0 && activeKey && (
              <div className="knot-group-assign">
                <span className="knot-group-assign-label">
                  {t('Assign', '归入分组')}: <strong>{activeLabel}</strong>
                </span>
                <div className="knot-group-chips">
                  {library.groups.map(g => {
                    const member = g.items.includes(activeKey)
                    return (
                      <button
                        key={g.id}
                        type="button"
                        className="knot-group-chip"
                        aria-pressed={member}
                        onClick={() => applyLibraryResult(toggleGroupMember(g.id, activeKey, library))}
                      >
                        <Bookmark aria-hidden="true" />
                        <span>{g.name}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {storageWarning && (
              <p className="knot-storage-warn" role="status">
                {storageWarning}
              </p>
            )}
          </div>
        )}
      </div>

      <div className="knot-sidebar-filters">
        <select
          aria-label={t('Filter by crossings', '按交叉数筛选')}
          value={filter.crossings}
          onChange={e =>
            setFilter(prev => ({ ...prev, crossings: e.target.value as CrossingsFilter }))
          }
        >
          <option value="all">{t('Crossings: All', '交叉数: 全部')}</option>
          <option value="0-2">{t('0–2 crossings', '0–2 交叉')}</option>
          {[3, 4, 5, 6, 7, 8, 9, 10].map(c => (
            <option key={c} value={String(c)}>
              {c} {t('crossings', '交叉')}
            </option>
          ))}
        </select>

        <select
          aria-label={t('Filter by genus', '按结属筛选')}
          value={filter.genus}
          onChange={e =>
            setFilter(prev => ({ ...prev, genus: e.target.value as GenusFilter }))
          }
        >
          <option value="all">{t('Genus: All', '结属: 全部')}</option>
          {[0, 1, 2, 3, 4].map(g => (
            <option key={g} value={String(g)}>
              g = {g}
            </option>
          ))}
        </select>

        <select
          aria-label={t('Filter by topology', '按拓扑性质筛选')}
          value={filter.topology}
          onChange={e =>
            setFilter(prev => ({ ...prev, topology: e.target.value as TopologyFilter }))
          }
        >
          <option value="all">{t('Topology: All', '拓扑: 全部')}</option>
          <option value="knot">{t('Knots (1 comp)', '单分量纽结')}</option>
          <option value="link">{t('Links (≥2 comp)', '多分链环')}</option>
          <option value="alternating">{t('Alternating', '交错结')}</option>
          <option value="non-alternating">{t('Non-alternating', '非交错结')}</option>
        </select>

        <select
          aria-label={t('Filter by braid class', '按辫类筛选')}
          value={filter.braidClass}
          onChange={e =>
            setFilter(prev => ({ ...prev, braidClass: e.target.value as BraidClassFilter }))
          }
        >
          <option value="all">{t('Braid: All', '辫类: 全部')}</option>
          <option value="positive">{t('Positive braid', '正辫')}</option>
          <option value="homogeneous">{t('Homogeneous', '齐次辫')}</option>
        </select>

        <select
          aria-label={t('Filter by strand count', '按股数筛选')}
          value={filter.strands}
          onChange={e =>
            setFilter(prev => ({ ...prev, strands: e.target.value as StrandsFilter }))
          }
        >
          <option value="all">{t('Strands: All', '股数: 全部')}</option>
          <option value="1-2">{t('1–2 strands', '1–2 股')}</option>
          <option value="3">{t('3 strands', '3 股')}</option>
          <option value="4">{t('4 strands', '4 股')}</option>
          <option value="5+">{t('5+ strands', '5+ 股')}</option>
        </select>

        {activeFilterCount > 0 && (
          <button
            type="button"
            className="text knot-filter-reset"
            onClick={() => setFilter(DEFAULT_KNOT_FILTER)}
          >
            <FilterX aria-hidden="true" />
            <span>{t('Reset', '重置')} ({activeFilterCount})</span>
          </button>
        )}
      </div>

      <div className="knot-sidebar-list" role="region" aria-label={t('Filtered knots', '筛选结果列表')}>
        {filteredItems.length === 0 ? (
          <p className="knot-empty">{t('No matching knots or links.', '没有匹配的纽结或链环。')}</p>
        ) : (
          <ul className="knot-list">
            {filteredItems.map(item => {
              const active = item.key === activeKey
              const fav = isFavorite(library, item.key)
              const primaryLabel = lang === 'zh' ? item.labelZh : item.labelEn
              const secondaryId =
                item.id && item.presetLabel && item.presetLabel !== item.id
                  ? item.displayId
                  : null
              return (
                <li key={item.key} className="knot-list-item" data-active={active}>
                  <button
                    type="button"
                    className="knot-item-select"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => onSelectKnot(item)}
                  >
                    <span className="knot-item-main">
                      <span className="knot-item-title">
                        {primaryLabel}
                        {secondaryId && <small className="knot-item-id">{secondaryId}</small>}
                      </span>
                      <code className="knot-item-word">{item.word || '∅'}</code>
                    </span>
                    <span className="knot-item-badges">
                      <span className="knot-badge">{item.crossingNumber}c</span>
                      <span className="knot-badge">g{item.genus}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="icon knot-item-star"
                    aria-pressed={fav}
                    aria-label={
                      fav
                        ? t(`Unfavorite ${primaryLabel}`, `取消收藏 ${primaryLabel}`)
                        : t(`Favorite ${primaryLabel}`, `收藏 ${primaryLabel}`)
                    }
                    onClick={() => handleToggleFavorite(item.key)}
                  >
                    <Star aria-hidden="true" fill={fav ? 'currentColor' : 'none'} />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <section className="knot-info-card" aria-label={t('KnotInfo metadata', 'KnotInfo 元数据')}>
        <div className="knot-info-head">
          <div>
            <h3>{activeLabel}</h3>
            {activeKnotInfoId && <small className="mono">{activeKnotInfoId}</small>}
          </div>
          {activeKnotInfoId === null ? (
            <span className="knot-source-badge" data-source="local">
              {t('Local / Link entry', '本地 / 链环条目')}
            </span>
          ) : (
            <span className="knot-source-badge" data-source={knotInfo?.source ?? 'offline-fallback'}>
              {sourceLabel}
            </span>
          )}
        </div>

        {activeKnotInfoId === null ? (
          <div className="knot-info-local">
            <p className="knot-info-note">
              {t(
                'Links, pretzels, and custom braids are analyzed locally without a single-knot KnotInfo page.',
                '链环、Pretzel 结与自定义辫词仅在本地计算拓扑信息，无单纽结 KnotInfo 页面。',
              )}
            </p>
            {localSummary && (
              <dl className="knot-info-grid">
                <div><dt>{t('Strands', '股数')}</dt><dd>{localSummary.strands}</dd></div>
                <div><dt>{t('Twists', '半扭数')}</dt><dd>{localSummary.twists}</dd></div>
                <div><dt>{t('Components', '分量')}</dt><dd>{localSummary.components}</dd></div>
                <div><dt><MathFormula tex="g(\Sigma)" /></dt><dd>{localSummary.genus}</dd></div>
              </dl>
            )}
          </div>
        ) : knotInfo ? (
          <>
            <dl className="knot-info-grid">
              {knotInfo.crossingNumber && (
                <div><dt>{t('Crossings', '交叉数')}</dt><dd>{knotInfo.crossingNumber}</dd></div>
              )}
              {knotInfo.threeGenus && (
                <div><dt>{t('3-Genus', '三维属')}</dt><dd>{knotInfo.threeGenus}</dd></div>
              )}
              {knotInfo.determinant && (
                <div><dt>{t('Determinant', '行列式')}</dt><dd>{knotInfo.determinant}</dd></div>
              )}
              {knotInfo.signature && (
                <div><dt>{t('Signature', '符号差')}</dt><dd>{knotInfo.signature}</dd></div>
              )}
              {knotInfo.unknottingNumber && (
                <div><dt>{t('Unknotting', '解结数')}</dt><dd>{knotInfo.unknottingNumber}</dd></div>
              )}
              {knotInfo.bridgeIndex && (
                <div><dt>{t('Bridge', '桥数')}</dt><dd>{knotInfo.bridgeIndex}</dd></div>
              )}
              {knotInfo.braidIndex && (
                <div><dt>{t('Braid index', '辫指数')}</dt><dd>{knotInfo.braidIndex}</dd></div>
              )}
              {knotInfo.fibered && (
                <div><dt>{t('Fibered', '纤维化')}</dt><dd>{knotInfo.fibered}</dd></div>
              )}
              {knotInfo.alternating && (
                <div><dt>{t('Alternating', '交错')}</dt><dd>{knotInfo.alternating}</dd></div>
              )}
              {knotInfo.dtName && (
                <div><dt>{t('DT name', 'DT 名')}</dt><dd>{knotInfo.dtName}</dd></div>
              )}
            </dl>
            {(knotInfo.alexanderPolynomial || knotInfo.jonesPolynomial) && (
              <div className="knot-info-polys">
                {knotInfo.alexanderPolynomial && (
                  <div className="knot-info-poly">
                    <span><MathFormula tex="\Delta(t)" /></span>
                    <MathFormula
                      tex={polyToLatex(knotInfo.alexanderPolynomial)}
                      fallback={knotInfo.alexanderPolynomial}
                    />
                  </div>
                )}
                {knotInfo.jonesPolynomial && (
                  <div className="knot-info-poly">
                    <span><MathFormula tex="V(t)" /></span>
                    <MathFormula
                      tex={polyToLatex(knotInfo.jonesPolynomial)}
                      fallback={knotInfo.jonesPolynomial}
                    />
                  </div>
                )}
              </div>
            )}
          </>
        ) : null}

        {syncNote && (
          <p className="knot-info-note" role="status">
            {syncNote}
          </p>
        )}

        <div className="knot-info-actions">
          <button
            type="button"
            className="outline"
            disabled={!activeKnotInfoId || syncing}
            aria-label={
              syncing
                ? t('Syncing KnotInfo metadata', '正在同步 KnotInfo 元数据')
                : t('Sync KnotInfo metadata', '同步 KnotInfo 元数据')
            }
            title={t('Sync KnotInfo metadata', '同步 KnotInfo 元数据')}
            data-tooltip={t('Sync KnotInfo', '同步 KnotInfo')}
            onClick={handleSyncKnotInfo}
          >
            <RefreshCw aria-hidden="true" className={syncing ? 'spin' : undefined} />
            <span className="knot-action-label">{syncing ? t('Syncing…', '同步中…') : t('Sync', '同步')}</span>
          </button>
          <button
            type="button"
            className="solid"
            disabled={!activeKnotInfoId}
            aria-label={t('Open on KnotInfo website', '打开 KnotInfo 页面')}
            title={t('Open on KnotInfo website', '打开 KnotInfo 页面')}
            data-tooltip={t('Open on KnotInfo', '在 KnotInfo 打开')}
            onClick={() => {
              if (activeKnotInfoId) {
                desktopBridge.openExternalKnotInfo('results', activeKnotInfoId)
              }
            }}
          >
            <span className="knot-action-label">{t('Open', '打开')}</span>
            <ExternalLink aria-hidden="true" />
          </button>
        </div>
      </section>
    </aside>
  )
}
