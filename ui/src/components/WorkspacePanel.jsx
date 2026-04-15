import React, { useState } from 'react';
import { 
  FolderOpen, Folder, File, ChevronRight, ChevronDown, FolderSearch 
} from 'lucide-react';

function FileTreeNode({ node, depth, selectedFiles, onToggleFile }) {
  const [isOpen, setIsOpen] = useState(false);
  const isDir = node.type === 'dir';

  const indentStyle = { paddingLeft: `${depth * 14}px` };

  if (isDir) {
    return (
      <div className="tree-folder">
        <div 
          className="tree-node" 
          style={indentStyle} 
          onClick={() => setIsOpen(!isOpen)}
        >
          <div className="tree-node-icon">
            {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </div>
          <div className="tree-node-icon" style={{ color: 'var(--accent)', marginLeft: 2, marginRight: 6 }}>
            {isOpen ? <FolderOpen size={14} /> : <Folder size={14} />}
          </div>
          <div className="tree-node-name">{node.name}</div>
        </div>
        
        {isOpen && node.children && (
          <div className="tree-children">
            {node.children.map(child => (
              <FileTreeNode 
                key={child.path} 
                node={child} 
                depth={depth + 1} 
                selectedFiles={selectedFiles}
                onToggleFile={onToggleFile}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  // File Node
  const isSelected = selectedFiles.includes(node.path);

  return (
    <div 
      className="tree-node" 
      style={indentStyle}
      onClick={() => onToggleFile(node.path)}
    >
      <div className="tree-node-icon" style={{ marginLeft: 16, marginRight: 6 }}>
        <File size={13} strokeWidth={2.5} />
      </div>
      <div className="tree-node-name" style={{ color: isSelected ? 'var(--text-primary)' : 'inherit' }}>
        {node.name}
      </div>
      <input 
        type="checkbox" 
        className="tree-node-checkbox" 
        checked={isSelected}
        onChange={() => {}} // handled by parent onClick
        onClick={(e) => e.stopPropagation()} // in case they aim exactly for checkbox, wait we actually want it to toggle either way
      />
    </div>
  );
}

export default function WorkspacePanel({ 
  workspaceRoot, 
  fileTree, 
  selectedFiles, 
  onPickWorkspace, 
  onToggleFile 
}) {
  return (
    <div className="workspace-panel">
      
      <div className="workspace-header">
        <div className="workspace-title">Workspace</div>
        
        {workspaceRoot ? (
          <div>
            <div className="workspace-root-name" title={workspaceRoot}>
              {workspaceRoot.split(/[\\/]/).pop()}
            </div>
            <button 
              className="btn btn-ghost" 
              style={{ padding: '4px 8px', fontSize: 10, marginTop: 8 }}
              onClick={onPickWorkspace}
            >
              <FolderSearch size={12} style={{ marginRight: 4 }} />
              Change Folder
            </button>
          </div>
        ) : (
          <button className="btn btn-primary" onClick={onPickWorkspace}>
            <FolderSearch size={14} />
            Open Folder
          </button>
        )}
      </div>

      <div className="file-tree-container">
        {fileTree && fileTree.length > 0 ? (
          <div className="tree-root">
            {fileTree.map(node => (
              <FileTreeNode 
                key={node.path} 
                node={node} 
                depth={0} 
                selectedFiles={selectedFiles}
                onToggleFile={onToggleFile}
              />
            ))}
          </div>
        ) : (
          <div style={{ color: 'var(--text-muted)', fontSize: 12, textAlign: 'center', marginTop: 40 }}>
            {workspaceRoot ? 'Folder is empty.' : 'No folder opened.'}
          </div>
        )}
      </div>
      
    </div>
  );
}
