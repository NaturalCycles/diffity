import {
  useEffect,
  useMemo,
  useState,
  useCallback,
  useRef,
  useImperativeHandle,
  forwardRef,
} from 'react'
import type { DiffFile } from '../../../shared/parser/index.js'
import {
  buildFileTree,
  collapseSingleChildDirs,
  sortTree,
  filterTree,
  filterTreeToPaths,
  collectAllDirPaths,
} from '../../lib/file-tree.js'
import { FileTreeItem } from './file-tree-item.js'

interface FileTreeProps {
  files: DiffFile[]
  search: string
  activeFile: string | null
  reviewedFiles: Set<string>
  commentCountsByFile: Map<string, number>
  /** Limits the tree to these files; null shows every file. */
  onlyPaths: ReadonlySet<string> | null
  /** What an empty tree says when no search is set. */
  emptyText: string
  onFileClick: (path: string) => void
  onExpandedStateChange?: (allExpanded: boolean) => void
}

export interface FileTreeHandle {
  expandAll: () => void
  collapseAll: () => void
}

export const FileTree = forwardRef<FileTreeHandle, FileTreeProps>(function FileTree(props, ref) {
  const {
    files,
    search,
    activeFile,
    reviewedFiles,
    commentCountsByFile,
    onlyPaths,
    emptyText,
    onFileClick,
    onExpandedStateChange,
  } = props

  const tree = useMemo(() => {
    return sortTree(collapseSingleChildDirs(buildFileTree(files)))
  }, [files])

  const prevTreeRef = useRef(tree)
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(
    () => new Set(collectAllDirPaths(tree)),
  )

  if (prevTreeRef.current !== tree) {
    prevTreeRef.current = tree
    setExpandedDirs(new Set(collectAllDirPaths(tree)))
  }

  const baseTree = useMemo(() => {
    return onlyPaths ? filterTreeToPaths(tree, onlyPaths) : tree
  }, [tree, onlyPaths])

  const displayTree = useMemo(() => {
    if (!search) {
      return baseTree
    }
    return filterTree(baseTree, search)
  }, [baseTree, search])

  const effectiveExpandedDirs = useMemo(() => {
    if (search || onlyPaths) {
      return new Set(collectAllDirPaths(displayTree))
    }
    return expandedDirs
  }, [search, onlyPaths, displayTree, expandedDirs])

  const allDirPaths = useMemo(() => collectAllDirPaths(tree), [tree])

  useImperativeHandle(
    ref,
    () => ({
      expandAll: () => setExpandedDirs(new Set(allDirPaths)),
      collapseAll: () => setExpandedDirs(new Set()),
    }),
    [allDirPaths],
  )

  useEffect(() => {
    if (!onExpandedStateChange || allDirPaths.length === 0) {
      return
    }
    onExpandedStateChange(expandedDirs.size >= allDirPaths.length)
  }, [expandedDirs, allDirPaths, onExpandedStateChange])

  const handleToggleDir = useCallback((path: string) => {
    setExpandedDirs(prev => {
      const next = new Set(prev)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
      }
      return next
    })
  }, [])

  return (
    <div className="flex-1 overflow-y-auto py-1">
      {displayTree.length === 0 ? (
        <div className="px-4 py-6 text-center text-xs text-text-muted">
          {search ? 'No matching files' : emptyText}
        </div>
      ) : (
        displayTree.map(node => (
          <FileTreeItem
            key={node.path}
            node={node}
            depth={0}
            activeFile={activeFile}
            reviewedFiles={reviewedFiles}
            commentCountsByFile={commentCountsByFile}
            expandedDirs={effectiveExpandedDirs}
            onToggleDir={handleToggleDir}
            onFileClick={onFileClick}
          />
        ))
      )}
    </div>
  )
})
