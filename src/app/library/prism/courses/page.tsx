"use client";

import React, { useState, useRef, useMemo, useCallback, useEffect } from 'react';
import { BookText, CornerDownLeft, Search } from 'lucide-react';
import Link from 'next/link';
import { supabase } from '@/lib/supabaseClient';
import { toast } from 'sonner';
import { useCourses, useCourseChapters, useChapterContent, useCourseFormulas, useCourseSearchChapters } from '../hooks/usePrismData';
import type { Course, CourseFormula } from '../types';
import { indexHeadingsFromNotes } from '@/lib/headingIndex';

import { CourseSidebar } from './components/CourseSidebar';
import { CourseContentView } from './components/CourseContentView';

export const CHAPTER_ID_FORMULA_OVERVIEW = 'formula-overview';

export default function CoursesPage() {
    // ============================================================
    // STATE
    // ============================================================
    const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null);
    const [selectedChapterId, setSelectedChapterId] = useState<string | null>(null);
    const [courseSearchDraft, setCourseSearchDraft] = useState('');
    const [courseSearchQuery, setCourseSearchQuery] = useState('');
    const [isAdmin, setIsAdmin] = useState(false);

    useEffect(() => {
        supabase.auth.getSession().then(({ data: { session } }) => {
            setIsAdmin(!!session);
        });
    }, []);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const courseId = new URLSearchParams(window.location.search).get('course');
        if (courseId) {
            setSelectedCourseId(courseId);
            setSelectedChapterId(null);
        }
    }, []);

    // ============================================================
    // DATA HOOKS
    // ============================================================
    const { courses, isLoading: isLoadingCourses, mutate: mutateCourses } = useCourses();
    const { chapters, isLoading: isLoadingChapters, mutate: mutateChapters } = useCourseChapters(selectedCourseId);
    const { searchChapters, isLoading: isLoadingSearchChapters } = useCourseSearchChapters(selectedCourseId);
    const { chapter, isLoading: isLoadingChapter, mutate: mutateChapter } = useChapterContent(selectedChapterId);
    const { formulas, mutate: mutateFormulas } = useCourseFormulas(selectedCourseId);

    const selectedCourse = courses.find(c => c.id === selectedCourseId);
    const shouldShowCourseSearch = Boolean(selectedCourseId && !selectedChapterId && chapters.length > 0);

    // ============================================================
    // NOTE HEADINGS (for TOC - Level 3 sidebar)
    // ============================================================
    const noteHeadings = useMemo(() => {
        // Mode 1: Formula Overview - TOC is chapters with formulas
        if (selectedChapterId === CHAPTER_ID_FORMULA_OVERVIEW) {
            const chapterIdsWithFormulas = new Set(formulas.map(f => f.chapter_id).filter(Boolean));
            return chapters
                .filter(ch => chapterIdsWithFormulas.has(ch.id))
                .map(ch => ({
                    level: 1,
                    text: ch.title,
                    id: `overview-chapter-${ch.id}`
                }));
        }

        // Mode 2: Regular Chapter - TOC is note headings
        return indexHeadingsFromNotes(chapter?.notes);
    }, [chapter?.notes, chapters, formulas, selectedChapterId]);

    // ============================================================
    // HANDLERS
    // ============================================================

    const handleSelectCourse = useCallback((courseId: string) => {
        setSelectedCourseId(courseId);
        setSelectedChapterId(null);
        setCourseSearchDraft('');
        setCourseSearchQuery('');
    }, []);

    const handleDeselectCourse = useCallback(() => {
        setSelectedCourseId(null);
        setSelectedChapterId(null);
        setCourseSearchDraft('');
        setCourseSearchQuery('');
    }, []);

    const handleSelectChapter = useCallback((chapterId: string) => {
        if (chapterId === '') {
            // Going back to chapter list
            setSelectedChapterId(null);
        } else {
            setSelectedChapterId(chapterId);
        }
    }, []);

    const handleCourseSearchSubmit = useCallback((event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setCourseSearchQuery(courseSearchDraft.trim());
    }, [courseSearchDraft]);

    const handleCreateChapter = useCallback(async () => {
        if (!selectedCourseId) return;
        const title = prompt('请输入章节标题：');
        if (!title?.trim()) return;

        try {
            const { data: lastChapter, error: orderError } = await supabase
                .from('prism_course_chapters')
                .select('sort_order')
                .eq('course_id', selectedCourseId)
                .order('sort_order', { ascending: false })
                .limit(1)
                .maybeSingle();
            if (orderError) throw orderError;

            const { error } = await supabase.from('prism_course_chapters').insert({
                course_id: selectedCourseId,
                title: title.trim(),
                sort_order: (lastChapter?.sort_order ?? -1) + 1,
            });
            if (error) throw error;
            toast.success('章节创建成功');
            mutateChapters();
        } catch (e) {
            toast.error('创建失败');
            console.error(e);
        }
    }, [selectedCourseId, mutateChapters]);

    const handleSaveNotes = useCallback(async (chapterId: string, notes: string) => {
        try {
            const { error } = await supabase
                .from('prism_course_chapters')
                .update({ notes })
                .eq('id', chapterId);
            if (error) throw error;
            toast.success('笔记已保存');
            mutateChapter();
        } catch (e) {
            toast.error('保存失败');
            console.error(e);
        }
    }, [mutateChapter]);

    const handleUpdateChapterTitle = useCallback(async (chapterId: string, title: string) => {
        try {
            const { error } = await supabase
                .from('prism_course_chapters')
                .update({ title })
                .eq('id', chapterId);
            if (error) throw error;
            toast.success('标题已更新');
            mutateChapters();
            mutateChapter();
        } catch (e) {
            toast.error('更新失败');
            console.error(e);
        }
    }, [mutateChapters, mutateChapter]);

    const handleDeleteChapter = useCallback(async (chapterId: string) => {
        try {
            const { error } = await supabase
                .from('prism_course_chapters')
                .delete()
                .eq('id', chapterId);
            if (error) throw error;
            toast.success('章节已删除');
            setSelectedChapterId(null);
            mutateChapters();
        } catch (e) {
            toast.error('删除失败');
            console.error(e);
        }
    }, [mutateChapters]);

    const handleRenameChapter = useCallback(async (chapterId: string, currentTitle: string) => {
        const newTitle = prompt('请输入新的章节标题：', currentTitle);
        if (!newTitle?.trim() || newTitle.trim() === currentTitle) return;
        try {
            const { error } = await supabase
                .from('prism_course_chapters')
                .update({ title: newTitle.trim() })
                .eq('id', chapterId);
            if (error) throw error;
            toast.success('章节已重命名');
            mutateChapters();
            mutateChapter();
        } catch (e) {
            toast.error('重命名失败');
            console.error(e);
        }
    }, [mutateChapters, mutateChapter]);

    const handleDeleteChapterFromSidebar = useCallback(async (chapterId: string) => {
        if (!confirm('确定删除此章节？')) return;
        await handleDeleteChapter(chapterId);
    }, [handleDeleteChapter]);

    // Formula handlers
    const handleSaveFormula = useCallback(async (formula: Partial<CourseFormula>) => {
        try {
            if (!formula.course_id) throw new Error('A course is required to create a formula.');

            const chapterId = formula.chapter_id || null;
            let orderQuery = supabase
                .from('prism_course_formulas')
                .select('sort_order')
                .eq('course_id', formula.course_id)
                .order('sort_order', { ascending: false })
                .limit(1);

            orderQuery = chapterId
                ? orderQuery.eq('chapter_id', chapterId)
                : orderQuery.is('chapter_id', null);

            const { data: lastFormula, error: orderError } = await orderQuery.maybeSingle();
            if (orderError) throw orderError;

            const { error } = await supabase.from('prism_course_formulas').insert({
                ...formula,
                chapter_id: chapterId,
                sort_order: (lastFormula?.sort_order ?? -1) + 1,
            });
            if (error) throw error;
            toast.success('公式已添加');
            mutateFormulas();
        } catch (e) {
            toast.error('添加失败');
            console.error(e);
        }
    }, [mutateFormulas]);

    const handleDeleteFormula = useCallback(async (formulaId: string) => {
        if (!confirm('确定删除此公式？')) return;
        try {
            const { error } = await supabase.from('prism_course_formulas').delete().eq('id', formulaId);
            if (error) throw error;
            toast.success('公式已删除');
            mutateFormulas();
        } catch (e) {
            toast.error('删除失败');
            console.error(e);
        }
    }, [mutateFormulas]);

    const handleUpdateFormula = useCallback(async (formulaId: string, updates: Partial<CourseFormula>) => {
        try {
            const { error } = await supabase.from('prism_course_formulas').update(updates).eq('id', formulaId);
            if (error) throw error;
            toast.success('公式已更新');
            mutateFormulas();
        } catch (e) {
            toast.error('更新失败');
            console.error(e);
        }
    }, [mutateFormulas]);

    const handleReorderFormulas = useCallback(async (updates: Array<{ id: string; sort_order: number }>) => {
        try {
            const results = await Promise.all(
                updates.map(update =>
                    supabase
                        .from('prism_course_formulas')
                        .update({ sort_order: update.sort_order })
                        .eq('id', update.id)
                )
            );
            const failedUpdate = results.find(result => result.error);
            if (failedUpdate?.error) throw failedUpdate.error;

            toast.success('公式顺序已更新');
            mutateFormulas();
        } catch (e) {
            toast.error('排序失败');
            console.error(e);
        }
    }, [mutateFormulas]);

    const handleReorderCourses = useCallback(async (orderedCourses: Course[]) => {
        const nextCourses = orderedCourses.map((course, idx) => ({
            ...course,
            sort_order: idx,
        }));
        await mutateCourses(nextCourses, { revalidate: false });

        try {
            const results = await Promise.all(
                nextCourses.map((course) =>
                    supabase
                        .from('prism_courses')
                        .update({ sort_order: course.sort_order })
                        .eq('id', course.id)
                )
            );
            const failed = results.find((res) => res.error);
            if (failed?.error) throw failed.error;
        } catch (e) {
            toast.error('课程排序保存失败');
            console.error(e);
            await mutateCourses();
        }
    }, [mutateCourses]);

    // ============================================================
    // RENDER
    // ============================================================

    return (
        <div className="h-screen bg-[#faf9f7] text-slate-800 flex overflow-hidden">
            {/* Sidebar spans full height */}
            <CourseSidebar
                courses={courses}
                chapters={chapters}
                formulas={formulas}
                selectedCourseId={selectedCourseId}
                selectedChapterId={selectedChapterId}
                noteHeadings={noteHeadings}
                isLoadingCourses={isLoadingCourses}
                isLoadingChapters={isLoadingChapters}
                isAdmin={isAdmin}
                onSelectCourse={handleSelectCourse}
                onSelectChapter={handleSelectChapter}
                onCreateChapter={handleCreateChapter}
                onDeselectCourse={handleDeselectCourse}
                onRenameChapter={handleRenameChapter}
                onDeleteChapter={handleDeleteChapterFromSidebar}
                onReorderCourses={handleReorderCourses}
            />

            {/* Right side container */}
            <div className="flex-1 flex flex-col min-w-0 relative">
                {/* Header */}
                <header className="shrink-0 w-full px-6 py-4 flex justify-between items-center gap-4 bg-white/80 backdrop-blur-sm z-20 border-b border-stone-200/70">
                    {shouldShowCourseSearch ? (
                        <form onSubmit={handleCourseSearchSubmit} className="w-full max-w-xl">
                            <div className="flex items-center gap-2 rounded-2xl border border-stone-200/80 bg-[#faf9f7] px-3 py-2 shadow-sm shadow-stone-200/40 focus-within:border-violet-200 focus-within:bg-white transition-colors">
                                <Search size={17} className="text-stone-400 shrink-0" strokeWidth={1.8} />
                                <input
                                    value={courseSearchDraft}
                                    onChange={(event) => {
                                        const value = event.target.value;
                                        setCourseSearchDraft(value);
                                        if (!value.trim()) setCourseSearchQuery('');
                                    }}
                                    placeholder="在当前课程中搜索正文与公式..."
                                    className="min-w-0 flex-1 bg-transparent text-sm text-stone-700 placeholder:text-stone-400 focus:outline-none"
                                />
                                <button
                                    type="submit"
                                    className="hidden sm:flex items-center gap-1.5 rounded-xl bg-stone-800 px-3 py-1.5 text-[11px] font-bold text-white shadow-sm hover:bg-stone-900 transition-colors"
                                >
                                    搜索
                                    <CornerDownLeft size={12} />
                                </button>
                            </div>
                        </form>
                    ) : (
                        <div className="min-w-0 flex-1" />
                    )}
                    <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-lg bg-violet-50 flex items-center justify-center border border-violet-100">
                            <BookText size={18} className="text-violet-500" strokeWidth={2} />
                        </div>
                        <h1 className="text-lg font-serif font-bold text-stone-700">
                            课程笔记
                        </h1>
                        {selectedCourse && (
                            <span className="text-[12px] font-mono text-stone-400 ml-2 before:content-['/'] before:mr-2 before:text-stone-300">
                                {selectedCourse.name}
                            </span>
                        )}
                    </div>
                </header>

                {/* Main Content */}
                <main className="flex-1 flex overflow-hidden">
                    <CourseContentView
                        key={selectedChapterId ?? selectedCourseId ?? 'no-selection'}
                        chapter={chapter}
                        formulas={formulas}
                        chapters={chapters}
                        searchChapters={searchChapters}
                        courseId={selectedCourseId || ''}
                        courseName={selectedCourse?.name || ''}
                        selectedChapterId={selectedChapterId}
                        isLoadingChapter={isLoadingChapter && selectedChapterId !== CHAPTER_ID_FORMULA_OVERVIEW}
                        isLoadingCourseSearch={isLoadingSearchChapters}
                        onSaveNotes={handleSaveNotes}
                        onUpdateChapterTitle={handleUpdateChapterTitle}
                        onDeleteChapter={handleDeleteChapter}
                        onSaveFormula={handleSaveFormula}
                        onDeleteFormula={handleDeleteFormula}
                        onUpdateFormula={handleUpdateFormula}
                        onReorderFormulas={handleReorderFormulas}
                        onCreateFirstChapter={handleCreateChapter}
                        hasChapters={chapters.length > 0}
                        courseSearchQuery={courseSearchQuery}
                    />
                </main>
            </div>
        </div>
    );
}
