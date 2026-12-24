import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import React, { useCallback, useState } from "react";
import { ActivityIndicator, FlatList, StyleSheet, Text, TextInput, View } from "react-native";

import * as database from "@/api/database";
import type { SavedSort } from "@/api/database";
import type { TmdbMovie } from "@/api/tmdb";
import { getMovieDetails } from "@/api/tmdb/movieDetailsCache";
import AnimatedPressable from "@/components/AnimatedPressable";
import AppShell from "@/components/AppShell";
import PageHeader from "@/components/PageHeader";
import VerticalMovieCard from "@/components/VerticalMovieCard";
import { useBookmarkIds } from "@/hooks/useBookmarks";
import Theme from "@/theme";
import { getPosterColumns, useResponsiveLayout } from "@/theme/layout";
import { blurActiveElementBeforeNavigate } from "@/utils/focus";
import {
  filterSavedMovies,
  savedCountLabel,
  savedMoviesLoadFailureMessage,
  settleInOrder,
  sortSavedMovies,
} from "./loadSavedMovies";

type SortOption = {
  value: SavedSort;
  label: string;
  accessibilityLabel: string;
};

const SORT_OPTIONS: SortOption[] = [
  { value: "RECENT", label: "Recent", accessibilityLabel: "Sort by recently saved" },
  { value: "TITLE", label: "Title A–Z", accessibilityLabel: "Sort by title" },
  { value: "RATING", label: "Top rated", accessibilityLabel: "Sort by rating" },
];

const Saved = () => {
  const navigation = useNavigation();
  const { contentWidth, isCompact } = useResponsiveLayout();
  const columns = getPosterColumns(contentWidth);
  // Live bookmark IDs: removing one here (or on any other screen) updates the
  // list and the header count immediately.
  const savedIds = useBookmarkIds();
  const [sort, setSort] = useState<SavedSort>("RECENT");
  const [filterText, setFilterText] = useState("");

  // The order is a preference, so re-read it whenever Saved is shown. It is
  // stored on change, not on every render, so a failed write cannot flip it back.
  useFocusEffect(
    useCallback(() => {
      let isActive = true;

      database.getSavedSort().then((savedSort) => {
        if (isActive) setSort(savedSort);
      });

      return () => {
        isActive = false;
      };
    }, []),
  );

  const changeSort = (nextSort: SavedSort) => {
    setSort(nextSort);
    database.setSavedSort(nextSort);
  };

  const {
    data: savedMovies,
    isPending,
    isError,
    refetch,
  } = useQuery({
    queryKey: ["saved-movies", savedIds],
    queryFn: () => settleInOrder((savedIds ?? []).map((movieId) => getMovieDetails(movieId))),
    enabled: (savedIds?.length ?? 0) > 0,
    // Keep the current cards visible while a bookmark change reloads, so
    // removing one card does not flash the whole list.
    placeholderData: keepPreviousData,
  });

  // Count the bookmark ids, not the loaded cards, so the total is visible
  // while details are still loading and still includes ones that failed.
  const savedCountSubtitle = savedIds ? savedCountLabel(savedIds.length) : null;
  const loadedMovies = savedMovies?.values ?? [];
  const orderedMovies = filterSavedMovies(sortSavedMovies(loadedMovies, sort), filterText);
  const failedCount = savedMovies?.failedCount ?? 0;
  // A transport error, or every bookmark failing, is the full-page error.
  // Partial failures still render the movies that loaded.
  const allFailed = isError || (savedMovies !== undefined && loadedMovies.length === 0);

  const openMovie = (movie: TmdbMovie) => {
    blurActiveElementBeforeNavigate();
    navigation.navigate("MovieDetail", { movieId: movie.id });
  };

  const renderBody = () => {
    if (!savedIds) return null;

    if (savedIds.length === 0) {
      return (
        <View style={styles.state} testID="saved-empty-state">
          <Ionicons name="bookmark-outline" size={40} color={Theme.colors.textMuted} />
          <Text style={styles.stateTitle}>Save movies to watch later</Text>
          <Text style={styles.stateBody}>Tap the bookmark on any movie to keep it here.</Text>
          <AnimatedPressable
            onPress={() => navigation.navigate("Home")}
            accessibilityRole="button"
            contentStyle={styles.stateAction}
          >
            <Text style={styles.stateActionText}>Discover movies</Text>
          </AnimatedPressable>
        </View>
      );
    }

    if (isPending) {
      return (
        <View style={styles.state}>
          <ActivityIndicator color={Theme.colors.gold} />
        </View>
      );
    }

    if (allFailed) {
      return (
        <View style={styles.state}>
          <Text style={styles.stateTitle}>Couldn't load your saved movies</Text>
          <AnimatedPressable
            onPress={() => refetch()}
            accessibilityRole="button"
            contentStyle={styles.stateAction}
          >
            <Text style={styles.stateActionText}>Retry</Text>
          </AnimatedPressable>
        </View>
      );
    }

    if (orderedMovies.length === 0 && filterText.trim()) {
      return (
        <View style={styles.state} testID="saved-filter-empty">
          <Text style={styles.stateTitle}>No saved movie matches</Text>
          <Text style={styles.stateBody}>Try a different title.</Text>
          <AnimatedPressable
            onPress={() => setFilterText("")}
            accessibilityRole="button"
            accessibilityLabel="Clear saved filter"
            contentStyle={styles.stateAction}
            testID="saved-filter-empty-clear"
          >
            <Text style={styles.stateActionText}>Clear filter</Text>
          </AnimatedPressable>
        </View>
      );
    }

    return (
      <FlatList
        key={`saved-columns-${columns}`}
        data={orderedMovies}
        numColumns={columns}
        keyExtractor={(movie) => movie.id.toString()}
        ListHeaderComponent={
          failedCount > 0 ? (
            <View style={styles.partialError} testID="saved-partial-error">
              <Ionicons
                name="alert-circle-outline"
                size={18}
                color={Theme.colors.danger}
                accessible={false}
              />
              <Text style={styles.partialErrorText} accessibilityRole="alert">
                {savedMoviesLoadFailureMessage(failedCount)}
              </Text>
              <AnimatedPressable
                onPress={() => refetch()}
                accessibilityRole="button"
                accessibilityLabel="Retry"
                contentStyle={styles.partialErrorAction}
              >
                <Text style={styles.stateActionText}>Retry</Text>
              </AnimatedPressable>
            </View>
          ) : undefined
        }
        renderItem={({ item }) => (
          <VerticalMovieCard movie={item} columns={columns} onPosterPress={() => openMovie(item)} />
        )}
        style={styles.list}
        contentContainerStyle={[styles.listContent, { paddingHorizontal: isCompact ? 14 : 26 }]}
        testID="saved-movie-list"
      />
    );
  };

  return (
    <AppShell active="Saved">
      <PageHeader
        title="Saved"
        subtitle={savedCountSubtitle ?? undefined}
        subtitleTestID="saved-count"
      />
      <View style={styles.main}>
        {savedIds && savedIds.length > 1 ? (
          <View style={[styles.sortRow, { paddingHorizontal: isCompact ? 14 : 26 }]}>
            <View
              style={styles.sortGroup}
              accessibilityRole="radiogroup"
              accessibilityLabel="Sort saved movies"
            >
              {SORT_OPTIONS.map((option) => {
                const isSelected = option.value === sort;

                return (
                  <AnimatedPressable
                    key={option.value}
                    borderless
                    style={[styles.sortChip, isSelected ? styles.sortChipSelected : null]}
                    contentStyle={styles.sortChipContent}
                    onPress={() => changeSort(option.value)}
                    accessibilityRole="radio"
                    accessibilityLabel={option.accessibilityLabel}
                    aria-checked={isSelected}
                    testID={`saved-sort-${option.value.toLowerCase()}`}
                  >
                    <Text
                      style={[
                        styles.sortChipLabel,
                        isSelected ? styles.sortChipLabelSelected : null,
                      ]}
                    >
                      {option.label}
                    </Text>
                  </AnimatedPressable>
                );
              })}
            </View>
          </View>
        ) : null}
        {savedIds && savedIds.length > 1 ? (
          <View style={[styles.sortRow, { paddingHorizontal: isCompact ? 14 : 26 }]}>
            <View style={styles.filterInputWrap}>
              <TextInput
                value={filterText}
                onChangeText={setFilterText}
                placeholder="Filter saved by title"
                placeholderTextColor={Theme.colors.textMuted}
                accessibilityLabel="Filter saved movies by title"
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.filterInput}
                testID="saved-filter-input"
              />
              {filterText.length > 0 ? (
                <AnimatedPressable
                  borderless
                  onPress={() => setFilterText("")}
                  accessibilityRole="button"
                  accessibilityLabel="Clear saved filter"
                  contentStyle={styles.filterClearButton}
                  testID="saved-filter-clear"
                >
                  <Ionicons
                    name="close-circle"
                    size={18}
                    color={Theme.colors.textMuted}
                    accessible={false}
                  />
                </AnimatedPressable>
              ) : null}
            </View>
          </View>
        ) : null}
        {renderBody()}
      </View>
    </AppShell>
  );
};

export default Saved;

const styles = StyleSheet.create({
  main: {
    flex: 1,
    minHeight: 0,
    backgroundColor: Theme.colors.background,
  },
  sortRow: {
    width: "100%",
    maxWidth: Theme.layout.contentMaxWidth,
    alignSelf: "center",
    paddingTop: 12,
  },
  filterInputWrap: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 40,
    paddingLeft: 14,
    paddingRight: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Theme.colors.border,
    backgroundColor: Theme.colors.surface,
  },
  filterInput: {
    flex: 1,
    minHeight: 38,
    color: Theme.colors.text,
    fontFamily: Theme.fonts.body,
    fontSize: Theme.type.meta,
  },
  filterClearButton: {
    padding: 6,
    justifyContent: "center",
    alignItems: "center",
  },
  sortGroup: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  sortChip: {
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Theme.colors.border,
    backgroundColor: Theme.colors.surface,
  },
  sortChipSelected: {
    borderColor: Theme.colors.gold,
    backgroundColor: Theme.colors.surfaceAlt,
  },
  sortChipContent: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  sortChipLabel: {
    color: Theme.colors.accentLighter,
    fontFamily: Theme.fonts.medium,
    fontSize: Theme.type.caption,
  },
  sortChipLabelSelected: {
    color: Theme.colors.gold,
    fontFamily: Theme.fonts.semibold,
  },
  list: {
    flex: 1,
  },
  listContent: {
    width: "100%",
    maxWidth: Theme.layout.contentMaxWidth,
    alignSelf: "center",
    paddingVertical: 12,
  },
  state: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 24,
  },
  stateTitle: {
    color: Theme.colors.text,
    fontFamily: Theme.fonts.display,
    fontSize: Theme.type.title,
    textAlign: "center",
  },
  stateBody: {
    color: Theme.colors.textMuted,
    fontFamily: Theme.fonts.body,
    fontSize: Theme.type.meta,
    textAlign: "center",
  },
  stateAction: {
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  stateActionText: {
    color: Theme.colors.gold,
    fontFamily: Theme.fonts.semibold,
    fontSize: Theme.type.meta,
  },
  partialError: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 8,
    paddingLeft: 12,
    paddingRight: 4,
    paddingVertical: 4,
    borderRadius: 10,
    backgroundColor: Theme.colors.surface,
  },
  partialErrorText: {
    flex: 1,
    color: Theme.colors.text,
    fontFamily: Theme.fonts.body,
    fontSize: Theme.type.meta,
    lineHeight: 20,
  },
  partialErrorAction: {
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
});
