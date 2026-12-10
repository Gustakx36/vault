'use client';

import { useVaultState } from '@/hooks/useVaultState';
import { bestProgressOf, isCategoryReady, isItemFullyWatched } from '@/controllers/libraryController';
import { isEpisodeWatched } from '@/controllers/progressController';
import { displayTitleOf, normalizeForSearch } from '@/utils/formatters';
import MediaCard from '@/components/catalog/MediaCard';
import ContinueWatchingRow from '@/components/catalog/ContinueWatchingRow';
import type { LibraryDisplayItem } from '@/models/vaultAppState';

function SectionLoading({ label }: { label: string }) {
  return (
    <>
      {label && <div className="section-title">{label}</div>}
      <div className="loading">
        <div className="spinner" />
      </div>
    </>
  );
}

// Tudo que o card exibe é calculado aqui e passado como prop primitiva:
// o MediaCard é memoizado e só re-renderiza quando algo dele muda de verdade.
function renderCard(item: LibraryDisplayItem) {
  const progress = bestProgressOf(item);
  return (
    <MediaCard
      key={item.key}
      item={item}
      title={displayTitleOf(item)}
      poster={item.poster ?? null}
      overview={item.overview ?? null}
      tags={item.tags ?? null}
      streamType={item.stream_type}
      typeLabel={item.type.toUpperCase()}
      episodeCount={item.episodes.length}
      watchedEpisodeCount={
        item.episodes.length > 1 ? item.episodes.filter((episode) => isEpisodeWatched(episode.url)).length : 0
      }
      progressRatio={progress ? Math.min(1, progress.position / progress.duration) : 0}
      watched={isItemFullyWatched(item)}
    />
  );
}

function CategorySection({ label, items }: { label: string; items: LibraryDisplayItem[] }) {
  const unwatched = items.filter((item) => !isItemFullyWatched(item));
  const watched = items.filter((item) => isItemFullyWatched(item));
  return (
    <>
      <div className="section-title">{`${label} — ${items.length}`}</div>
      <div className="grid">
        {unwatched.map(renderCard)}
        {unwatched.length > 0 && watched.length > 0 && <div className="watched-divider">Assistidos</div>}
        {watched.map(renderCard)}
      </div>
    </>
  );
}

export default function CatalogSections({ loading }: { loading: boolean }) {
  const state = useVaultState();
  const query = normalizeForSearch(state.searchQuery);

  if (!state.isLoggedIn || (loading && !Object.keys(state.library).length && !state.continueWatchingItems.length)) {
    return (
      <main id="main">
        <div className="loading">
          <div className="spinner" />
          Carregando...
        </div>
      </main>
    );
  }

  const seenContinueWatching = new Set<string>();
  const continueWatchingFiltered = state.continueWatchingItems.filter((entry) => {
    if (
      (state.currentTab !== 'all' && entry.item_type !== state.currentTab) ||
      (query && !entry.item_title.toLowerCase().includes(state.searchQuery.toLowerCase()))
    ) {
      return false;
    }
    if (seenContinueWatching.has(entry.item_key)) return false;
    seenContinueWatching.add(entry.item_key);
    return true;
  });

  const continueWatchingReady = continueWatchingFiltered.every((entry) => {
    const item = state.libraryByKey[entry.item_key];
    return item && (item.backdrop || item.poster);
  });

  const sections: React.ReactNode[] = [];
  let anySection = false;

  for (const category of state.categories) {
    if (state.currentTab !== 'all' && state.currentTab !== category.type) continue;
    const allItems = state.library[category.type] || [];
    if (allItems.length === 0) continue;
    // spinner só até a 1ª revelação; depois mantém o grid (itens novos entram como placeholder)
    if (!state.readyTypes.has(category.type) && !isCategoryReady(category.type)) {
      sections.push(<SectionLoading key={category.type} label={category.label.toUpperCase()} />);
      anySection = true;
      continue;
    }
    state.readyTypes.add(category.type);
    const filteredItems = allItems
      .filter(
        (item) =>
          !query ||
          normalizeForSearch(item.title).includes(query) ||
          normalizeForSearch(item.pt_title || '').includes(query),
      )
      .sort((a, b) => normalizeForSearch(displayTitleOf(a)).localeCompare(normalizeForSearch(displayTitleOf(b))));
    if (filteredItems.length === 0) continue;
    sections.push(<CategorySection key={category.type} label={category.label.toUpperCase()} items={filteredItems} />);
    anySection = true;
  }

  return (
    <main id="main">
      {continueWatchingFiltered.length > 0 && (
        <>
          <div className="section-title">CONTINUAR ASSISTINDO</div>
          {continueWatchingReady ? <ContinueWatchingRow entries={continueWatchingFiltered} /> : <SectionLoading label="" />}
        </>
      )}
      {sections}
      {!anySection && !continueWatchingFiltered.length && <div className="loading">Nenhum resultado encontrado.</div>}
    </main>
  );
}
