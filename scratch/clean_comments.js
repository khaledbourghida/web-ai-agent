const fs = require('fs');
const path = require('path');

/**
 * Strips comments from JS code while preserving strings and regex literals.
 * This is a simplified state-machine approach.
 */
function stripComments(code) {
    let output = '';
    let i = 0;
    
    while (i < code.length) {
        const char = code[i];
        const next = code[i + 1];

        // 1. Single line comments //
        if (char === '/' && next === '/') {
            i += 2;
            while (i < code.length && code[i] !== '\n') {
                i++;
            }
            // keep the newline
            continue;
        }

        // 2. Multi-line comments /* */
        if (char === '/' && next === '*') {
            i += 2;
            while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) {
                i++;
            }
            i += 2;
            continue;
        }

        // 3. String literals (double quote)
        if (char === '"') {
            output += char;
            i++;
            while (i < code.length) {
                if (code[i] === '"' && code[i - 1] !== '\\') {
                    output += code[i];
                    i++;
                    break;
                }
                output += code[i];
                i++;
            }
            continue;
        }

        // 4. String literals (single quote)
        if (char === "'") {
            output += char;
            i++;
            while (i < code.length) {
                if (code[i] === "'" && code[i - 1] !== '\\') {
                    output += code[i];
                    i++;
                    break;
                }
                output += code[i];
                i++;
            }
            continue;
        }

        // 5. Template literals `
        if (char === '`') {
            output += char;
            i++;
            while (i < code.length) {
                if (code[i] === '`' && code[i - 1] !== '\\') {
                    output += code[i];
                    i++;
                    break;
                }
                output += code[i];
                i++;
            }
            continue;
        }

        // 6. Regex literals /.../
        // This is tricky because / can also be division.
        // Heuristic: if / is preceded by ( , = , [ , : , ? , ! , & , | , ; or starts the line.
        const prev = output.trim().slice(-1);
        if (char === '/' && ['(', '=', '[', ':', '?', '!', '&', '|', ';', ',', '\n', ''].includes(prev)) {
             output += char;
             i++;
             while (i < code.length) {
                 if (code[i] === '/' && code[i-1] !== '\\') {
                     output += code[i];
                     i++;
                     break;
                 }
                 output += code[i];
                 i++;
             }
             continue;
        }

        output += char;
        i++;
    }
    return output;
}

function processFile(filePath) {
    console.log(`Processing: ${filePath}`);
    const content = fs.readFileSync(filePath, 'utf-8');
    const lines = content.split('\n');
    
    let headerLines = [];
    let firstNonCommentIndex = -1;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        // Header: consecutive comments or empty lines from line 1
        if (line === '' || line.startsWith('//') || line.startsWith('/*') || line.startsWith('*')) {
            headerLines.push(lines[i]);
        } else {
            firstNonCommentIndex = i;
            break;
        }
    }

    if (firstNonCommentIndex === -1) {
        console.log(`  Skipping (all comments or empty)`);
        return;
    }

    const header = headerLines.join('\n');
    const body = lines.slice(firstNonCommentIndex).join('\n');
    
    const cleanedBody = stripComments(body);
    
    // Write back
    fs.writeFileSync(filePath, header + '\n' + cleanedBody, 'utf-8');
}

const targetDirs = [
    'agents',
    'server'
];

const targetFiles = [
    'main.js'
];

targetDirs.forEach(dir => {
    const fullDir = path.join(process.cwd(), dir);
    if (!fs.existsSync(fullDir)) return;
    
    const files = fs.readdirSync(fullDir);
    files.forEach(file => {
        if (file.endsWith('.js')) {
            processFile(path.join(fullDir, file));
        }
    });
});

targetFiles.forEach(file => {
    const fullPath = path.join(process.cwd(), file);
    if (fs.existsSync(fullPath)) {
        processFile(fullPath);
    }
});
