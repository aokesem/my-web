import React, { useEffect, useImperativeHandle, forwardRef } from 'react';
import { useEditor, EditorContent, Editor } from '@tiptap/react';
import { Extension, InputRule, PasteRule, markPasteRule } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import Heading from '@tiptap/extension-heading';
import Placeholder from '@tiptap/extension-placeholder';
import Image from '@tiptap/extension-image';
import { Table } from '@tiptap/extension-table';
import { TableRow } from '@tiptap/extension-table-row';
import { TableCell } from '@tiptap/extension-table-cell';
import { TableHeader } from '@tiptap/extension-table-header';
import { SlashCommand, suggestionOptions } from './slash-command';
import { MathExtension } from '@aarkue/tiptap-math-extension';
import { supabase } from '@/lib/supabaseClient';
import { compressImage } from '@/lib/imageUtils';
import { syncHeadingIdsInElement } from '@/lib/headingIndex';
import { shouldParseClipboardAsMarkdown, markdownToTiptapNodes } from '@/lib/markdownToTiptap';
import { common, createLowlight } from 'lowlight';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { TableBubbleMenu } from './table-bubble-menu';
import 'tippy.js/dist/tippy.css';
import 'katex/dist/katex.min.css';

// Native extension to support LaTeX bracket delimiters \[ ... \] (block) and \( ... \) (inline)
const LatexBracketExtension = Extension.create({
    name: 'latexBracket',

    addInputRules() {
        return [
            // Display math: \[ ... \]
            new InputRule({
                find: /\\\[([\s\S]+?)\\\]$/,
                handler: (props) => {
                    const latex = props.match[1]?.trim();
                    if (!latex) return;
                    props
                        .chain()
                        .insertContentAt(
                            { from: props.range.from, to: props.range.to },
                            [{ type: 'inlineMath', attrs: { latex, evaluate: 'no', display: 'yes' } }],
                            { updateSelection: true }
                        )
                        .run();
                },
            }),
            // Inline math: \( ... \)
            new InputRule({
                find: /\\\((.+?)\\\)$/,
                handler: (props) => {
                    const latex = props.match[1]?.trim();
                    if (!latex) return;
                    props
                        .chain()
                        .insertContentAt(
                            { from: props.range.from, to: props.range.to },
                            [{ type: 'inlineMath', attrs: { latex, evaluate: 'no', display: 'no' } }],
                            { updateSelection: true }
                        )
                        .run();
                },
            }),
        ];
    },

    addPasteRules() {
        return [
            // Display math: \[ ... \]
            new PasteRule({
                find: /\\\[([\s\S]+?)\\\]/g,
                handler: (props) => {
                    const latex = props.match[1]?.trim();
                    if (!latex) return;
                    props
                        .chain()
                        .insertContentAt(
                            { from: props.range.from, to: props.range.to },
                            [{ type: 'inlineMath', attrs: { latex, evaluate: 'no', display: 'yes' } }],
                            { updateSelection: true }
                        )
                        .run();
                },
            }),
            // Inline math: \( ... \)
            new PasteRule({
                find: /\\\((.+?)\\\)/g,
                handler: (props) => {
                    const latex = props.match[1]?.trim();
                    if (!latex) return;
                    props
                        .chain()
                        .insertContentAt(
                            { from: props.range.from, to: props.range.to },
                            [{ type: 'inlineMath', attrs: { latex, evaluate: 'no', display: 'no' } }],
                            { updateSelection: true }
                        )
                        .run();
                },
            }),
        ];
    },
});

// Native extension to support pasting inline code delimited by `...`
const CodePasteExtension = Extension.create({
    name: 'codePaste',

    addPasteRules() {
        return [
            markPasteRule({
                find: /(?:^|[^`])`([^`\n]+)`/g,
                type: this.editor.schema.marks.code,
            }),
        ];
    },
});


const lowlight = createLowlight(common);

// Helper: extract Supabase storage path from a public URL
function extractStoragePath(url: string, bucket: string): string | null {
    try {
        // URL format: https://<project>.supabase.co/storage/v1/object/public/<bucket>/<path>
        const marker = `/storage/v1/object/public/${bucket}/`;
        const idx = url.indexOf(marker);
        if (idx === -1) return null;
        return url.substring(idx + marker.length);
    } catch {
        return null;
    }
}

// Helper: delete an image from Supabase storage
async function deleteImageFromStorage(url: string, fallbackBucket: string) {
    if (!url || !url.includes('/storage/v1/object/public/')) return;
    try {
        const urlParts = url.split('/storage/v1/object/public/');
        if (urlParts.length < 2) return;
        const pathParts = urlParts[1].split('/');
        const bucket = pathParts[0] || fallbackBucket;
        const filePath = pathParts.slice(1).join('/');
        if (!filePath) return;
        const { error } = await supabase.storage.from(bucket).remove([filePath]);
        if (error) console.warn('Storage delete warning:', error.message);
    } catch (e) {
        console.warn('Failed to delete from storage:', e);
    }
}

// Custom Heading extension; ids are synchronized after render to keep duplicates unique
const HeadingWithId = Heading.extend({
    renderHTML({ node, HTMLAttributes }) {
        const level = node.attrs.level as number;
        return [`h${level}`, HTMLAttributes, 0];
    },
});

export interface BlockEditorProps {
    value?: string | Record<string, unknown>;
    onChange?: (json: Record<string, unknown>) => void;
    onSave?: () => void;
    editable?: boolean;
    placeholder?: string;
    className?: string;
    imageBucket?: string;
    imageFolder?: string;
}

export interface BlockEditorRef {
    editor: Editor | null;
}

export const BlockEditor = forwardRef<BlockEditorRef, BlockEditorProps>(({
    value = '',
    onChange,
    onSave,
    editable = true,
    placeholder = '按下 / 调出菜单...',
    className = '',
    imageBucket = 'course_images',
    imageFolder = 'notes',
}, ref) => {

    // Helper: upload image to Supabase storage
    const uploadImage = async (file: File): Promise<string | null> => {
        try {
            const processedFile = await compressImage(file);
            const fileExt = processedFile.name.split('.').pop() || 'webp';
            const fileName = `${Math.random().toString(36).substring(2, 15)}_${Date.now()}.${fileExt}`;
            const filePath = `${imageFolder}/${fileName}`;

            const { error: uploadError } = await supabase.storage
                .from(imageBucket)
                .upload(filePath, processedFile);
            if (uploadError) throw uploadError;

            const { data } = supabase.storage.from(imageBucket).getPublicUrl(filePath);
            return data.publicUrl;
        } catch (error) {
            console.error('Image upload failed:', error);
            return null;
        }
    };

    // TipTap 初始内容：{…} 视为 ProseMirror JSON；以 < 开头视为 getHTML 遗留；其余按 Markdown/纯文本
    const parseInitialContent = (val: string | Record<string, unknown>) => {
        if (typeof val === 'string') {
            const t = val.trim();
            if (t.startsWith('{')) {
                try {
                    return JSON.parse(val) as Record<string, unknown>;
                } catch {
                    return val;
                }
            }
            if (t.startsWith('<')) {
                return val;
            }
            // 若为含反引号的纯文本或 Markdown，转换为 HTML 标签使 TipTap 正常识别行内代码与代码块
            if (val.includes('`')) {
                let converted = val.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
                    const langClass = lang ? ` class="language-${lang}"` : '';
                    const escaped = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                    return `<pre><code${langClass}>${escaped}</code></pre>`;
                });
                converted = converted.replace(/`([^`\n]+)`/g, (_, code) => {
                    const escaped = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                    return `<code>${escaped}</code>`;
                });
                if (converted.includes('\n\n')) {
                    converted = converted
                        .split(/\n\s*\n/)
                        .map(p => p.trim().startsWith('<pre') ? p : `<p>${p.replace(/\n/g, '<br>')}</p>`)
                        .join('');
                }
                return converted;
            }
            return val;
        }
        return val;
    };

    const editor = useEditor({
        immediatelyRender: false,
        extensions: [
            StarterKit.configure({
                heading: false, // Disabled: using HeadingWithId instead
                codeBlock: false, // Disabled: using CodeBlockLowlight instead
            }),
            CodeBlockLowlight.configure({
                lowlight,
                defaultLanguage: 'python',
                HTMLAttributes: {
                    class: 'native-code-block',
                },
            }),
            HeadingWithId.configure({
                levels: [1, 2, 3, 4, 5, 6],
            }),
            Table.configure({
                resizable: true,
                HTMLAttributes: {
                    class: 'border-collapse table-auto w-full my-4 text-sm',
                },
            }),
            TableRow,
            TableHeader,
            TableCell,
            Image.configure({
                inline: false,
                allowBase64: false,
                HTMLAttributes: {
                    class: 'rounded-lg max-w-full mx-auto my-4 shadow-sm',
                },
            }),
            Placeholder.configure({
                placeholder: placeholder,
                emptyEditorClass: 'is-editor-empty',
            }),
            SlashCommand.configure({
                suggestion: suggestionOptions,
                imageBucket,
                imageFolder,
            }),
            MathExtension.configure({ 
                evaluation: false, 
                katexOptions: { macros: { "\\R": "\\mathbb{R}" } } 
            }),
            LatexBracketExtension,
            CodePasteExtension,
        ],
        content: parseInitialContent(value),
        editable: editable,
        editorProps: {
            attributes: {
                class: 'prose prose-stone prose-p:leading-relaxed prose-pre:bg-stone-100 prose-pre:text-stone-800 prose-code:before:content-none prose-code:after:content-none max-w-none text-[15px] focus:outline-none focus:ring-0 w-full min-h-[100px]',
            },
            handleKeyDown: (view, event) => {
                // Ctrl/Cmd + Enter => save
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    if (onSave) { onSave(); return true; }
                }
                // Ctrl/Cmd + S => save
                if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
                    if (onSave) { event.preventDefault(); onSave(); return true; }
                }
                // Backspace / Delete on image node => confirm + cleanup storage
                if (event.key === 'Backspace' || event.key === 'Delete') {
                    const { state } = view;
                    const { selection } = state;
                    // Check if a NodeSelection is on an image
                    if (selection instanceof NodeSelection && selection.node.type.name === 'image') {
                        const src = selection.node.attrs.src;
                        if (!window.confirm('确定删除此图片？删除后无法恢复。')) {
                            return true; // Block the delete
                        }
                        // Delete from storage
                        if (src) deleteImageFromStorage(src, imageBucket);
                        return false; // Allow Tiptap to delete the node
                    }
                    // Check node before cursor (for Backspace)
                    if (event.key === 'Backspace') {
                        const pos = selection.$from.pos;
                        if (pos > 0) {
                            const nodeBefore = state.doc.resolve(pos).nodeBefore;
                            if (nodeBefore && nodeBefore.type.name === 'image') {
                                const src = nodeBefore.attrs.src;
                                if (!window.confirm('确定删除此图片？删除后无法恢复。')) {
                                    return true;
                                }
                                if (src) deleteImageFromStorage(src, imageBucket);
                                return false;
                            }
                        }
                    }
                    // Check node after cursor (for Delete)
                    if (event.key === 'Delete') {
                        const pos = selection.$from.pos;
                        const nodeAfter = state.doc.resolve(pos).nodeAfter;
                        if (nodeAfter && nodeAfter.type.name === 'image') {
                            const src = nodeAfter.attrs.src;
                            if (!window.confirm('确定删除此图片？删除后无法恢复。')) {
                                return true;
                            }
                            if (src) deleteImageFromStorage(src, imageBucket);
                            return false;
                        }
                    }
                }
                // Tab: insert two spaces; Shift+Tab: remove up to two spaces before cursor (code-editor-like)
                if (event.key === 'Tab') {
                    const ed = editor;
                    if (!ed?.isEditable) return false;
                    event.preventDefault();
                    const { from } = ed.state.selection;
                    if (event.shiftKey) {
                        const one = from >= 1 ? ed.state.doc.textBetween(from - 1, from) : '';
                        const two = from >= 2 ? ed.state.doc.textBetween(from - 2, from - 1) : '';
                        if (from >= 2 && two === ' ' && one === ' ') {
                            ed.chain().focus().deleteRange({ from: from - 2, to: from }).run();
                        } else if (from >= 1 && one === ' ') {
                            ed.chain().focus().deleteRange({ from: from - 1, to: from }).run();
                        }
                    } else {
                        ed.chain().focus().insertContent('  ').run();
                    }
                    return true;
                }
                return false;
            },
            handlePaste: (view, event) => {
                const clipboardData = event.clipboardData;
                if (!clipboardData) return false;

                const items = clipboardData.items;
                if (items) {
                    for (let i = 0; i < items.length; i++) {
                        if (items[i].type.indexOf('image') !== -1) {
                            const file = items[i].getAsFile();
                            if (file) {
                                event.preventDefault();
                                uploadImage(file).then(url => {
                                    if (url && editor) {
                                        editor.chain().focus().setImage({ src: url }).run();
                                    }
                                });
                                return true;
                            }
                        }
                    }
                }

                if (!editor || !editor.isEditable) return false;

                // 光标位于代码块内部时保持原生纯文本粘贴，避免破坏代码内容
                if (view.state.selection.$from.parent.type.name === 'codeBlock') {
                    return false;
                }

                const plainText = clipboardData.getData('text/plain') || '';
                const htmlText = clipboardData.getData('text/html') || '';
                if (plainText && shouldParseClipboardAsMarkdown(plainText, htmlText)) {
                    const nodes = markdownToTiptapNodes(plainText);
                    if (nodes.length > 0) {
                        event.preventDefault();
                        editor.chain().focus().insertContent(nodes).run();
                        return true;
                    }
                }

                return false;
            },
        },
        onUpdate: ({ editor }) => {
            if (onChange) {
                onChange(editor.getJSON());
            }
        },
    });

    useImperativeHandle(ref, () => ({
        editor: editor
    }), [editor]);

    // Update editable state dynamically if needed
    useEffect(() => {
        if (editor && editor.isEditable !== editable) {
            editor.setEditable(editable);
        }
    }, [editable, editor]);

    useEffect(() => {
        if (!editor) return;

        const syncHeadings = () => {
            const root = editor.options.element;
            if (!root || typeof root !== 'object' || !('querySelectorAll' in root)) return;
            syncHeadingIdsInElement(root as ParentNode);
        };

        syncHeadings();
        editor.on('create', syncHeadings);
        editor.on('update', syncHeadings);

        return () => {
            editor.off('create', syncHeadings);
            editor.off('update', syncHeadings);
        };
    }, [editor, value]);

    // Handle external value changes (only if editor content is deeply different)
    useEffect(() => {
        if (!editor || value === undefined) return;
        if (typeof value === 'string' && !value.trim().startsWith('{')) {
            // Only update if it's external Markdown loading
        }
    }, [value, editor]);

    if (!editor) {
        return null;
    }

    return (
        <div className={`block-editor-wrapper relative ${className}`}>
            <style dangerouslySetInnerHTML={{
                __html: `
                /* Placeholder styles */
                .is-editor-empty:first-child::before {
                    color: #a8a29e;
                    content: attr(data-placeholder);
                    float: left;
                    height: 0;
                    pointer-events: none;
                }

                /* Inline code styles */
                .prose :not(pre) > code {
                    background-color: #f5f5f4;
                    color: #1c1917;
                    border: 1px solid #e7e5e4;
                    border-radius: 0.375rem;
                    padding: 0.15rem 0.4rem;
                    font-size: 0.875em;
                    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
                    font-weight: 500;
                }
                .prose :not(pre) > code::before,
                .prose :not(pre) > code::after {
                    content: "" !important;
                }

                /* Table styles */
                .prose table {
                    border-collapse: collapse;
                    margin: 1.5rem 0;
                    width: 100%;
                    table-layout: auto;
                    overflow: hidden;
                    border-radius: 0.5rem;
                }
                .prose table td,
                .prose table th {
                    min-width: 1em;
                    border: 1px solid #d6d3d1;
                    padding: 0.6rem 0.8rem;
                    vertical-align: top;
                    box-sizing: border-box;
                    position: relative;
                }
                .prose table th {
                    font-weight: 600;
                    text-align: left;
                    background-color: #f5f5f4;
                    color: #44403c;
                }
                .prose table .selectedCell:after {
                    z-index: 2;
                    position: absolute;
                    content: "";
                    left: 0; right: 0; top: 0; bottom: 0;
                    background: rgba(45, 212, 191, 0.15);
                    pointer-events: none;
                }
                .prose table .column-resize-handle {
                    position: absolute;
                    right: -2px;
                    top: 0;
                    bottom: -0.5px;
                    width: 4px;
                    background-color: #2dd4bf;
                    pointer-events: none;
                }
            `}} />
            <TableBubbleMenu editor={editor} />
            <EditorContent editor={editor} />
        </div>
    );
});
BlockEditor.displayName = 'BlockEditor';
