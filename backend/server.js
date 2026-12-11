const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const sharp = require('sharp');

const app = express();
const PORT = process.env.PORT || 3000;
const FRONT_MATTER_REG = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n)?/
const FRONT_MATTER_LINE_REG = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/;

app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
        return res.sendStatus(204);
    }
    next();
});
app.use(express.json({
    limit: '20mb'
}));

const galleryDir = path.join(__dirname, 'gallery');
const thumbDir = path.join(__dirname, 'thumbs');
const storyDir = path.join(__dirname, 'story');

app.use('/gallery', express.static(galleryDir));
app.use('/thumbs', express.static(thumbDir));
app.use('/story', express.static(storyDir));

const excludedProjectDirs = new Set(['frontend', 'backend', 'pigchat']);

async function readProjectIndex(directory) {
    try {
        return await fs.promises.readFile(path.join(directory, 'index.html'), 'utf8');
    } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
        throw error;
    }
}

app.get('/api/projects', async (req, res) => {
    try {
        const root = process.env.PROJECTS_WWW_ROOT || '/srv/www';
        const entries = await fs.promises.readdir(root, {withFileTypes: true});
        const pages = new Map();
        for (const entry of entries) {
            if (!entry.isDirectory() || excludedProjectDirs.has(entry.name)) continue;
            const project = path.resolve(root, entry.name);
            for (const directory of [project, path.join(project, 'frontend')]) {
                const html = await readProjectIndex(directory);
                if (html === null) continue;
                const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
                pages.set(directory, title?.[1].trim() || entry.name);
            }
        }
        if (!pages.size) return res.json([]);

        const configPath = process.env.PROJECTS_NGINX_CONFIG || '/etc/nginx/sites-enabled/personal.conf';
        const config = (await fs.promises.readFile(configPath, 'utf8')).replace(/#[^\n]*/g, '');
        const projects = [];
        // Public single-level static mounts in the site's Nginx config.
        const locations = /\blocation\s+(?:\^~\s+)?(\/[\w-]+\/)\s*\{([^{}]*)}/g;
        for (const [, url, body] of config.matchAll(locations)) {
            const directives = body.split(';').map(line => line.trim()).filter(Boolean);
            if (!directives.every(line => /^(?:alias|index|try_files)\s/.test(line))) continue;
            const alias = directives.find(line => /^alias\s+/.test(line));
            if (!alias || !directives.some(line => /^index\s+index\.html(?:\s|$)/.test(line))) continue;
            const directory = alias.replace(/^alias\s+/, '').replace(/^"(.+)"$/, '$1');
            if (!path.isAbsolute(directory)) continue;
            const title = pages.get(path.resolve(directory));
            if (title) projects.push({url, title});
        }
        res.json(projects);
    } catch (error) {
        console.error('读取项目配置失败', error.message);
        res.status(503).json({error: '项目列表暂不可用'});
    }
});

app.get('/api/gallery', async (req, res) => {
    try {
        const files = await fs.promises.readdir(galleryDir);
        const fileList = await Promise.all(files
            .filter(file => !file.startsWith('.'))
            .map(async file => {
                const stat = await fs.promises.stat(path.join(galleryDir, file));
                return {
                    name: file, time: stat.mtimeMs
                };
            }));
        fileList.sort((a, b) => b.time - a.time);
        res.json(fileList.map(file => file.name));
    } catch (err) {
        res.status(500).json({error: 'no gallery'});
    }
});

const createThumb = async fileName => {
    const sourcePath = path.join(galleryDir, fileName);
    const thumbName = path.parse(fileName).name + '.webp';
    const thumbPath = path.join(thumbDir, thumbName);
    const inputBuffer = await fs.promises.readFile(sourcePath);
    await sharp(inputBuffer)
        .resize({width: 600, withoutEnlargement: true})
        .webp({quality: 80})
        .toFile(thumbPath);
};

const galleryStorage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, galleryDir);
    }, filename: (req, file, cb) => {
        cb(null, Buffer.from(file.originalname, 'latin1').toString('utf8'));
    }
});

const galleryAdd = multer({
    storage: galleryStorage, limits: {
        fileSize: 50 * 1024 * 1024
    }
});

app.post('/api/admin/gallery/add', galleryAdd.array('files', 20), async (req, res) => {
    await Promise.all(req.files.map(file => createThumb(file.filename)));
    res.json({message: 'success'});
});

app.post('/api/admin/gallery/touch', async (req, res) => {
    try {
        const {file} = req.body;
        const filePath = path.join(galleryDir, path.basename(String(file || '')));
        const stat = await fs.promises.stat(filePath);
        if (!stat.isFile()) {
            return res.status(404).json({error: 'file not found'});
        }
        const now = new Date();
        await fs.promises.utimes(filePath, now, now);
        res.json({message: 'success'});
    } catch (err) {
        console.error('touch gallery failed', err);
        res.status(500).json({error: 'failed'});
    }
});

app.get('/api/story/timeline', async (req, res) => {
    try {
        const infoDir = path.join(storyDir, 'info');
        const files = await fs.promises.readdir(infoDir);
        const timeline = [];
        const markdownFiles = files.filter(file => file.endsWith('.md'));
        const now = new Date();
        const currentMonth = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
        markdownFiles.forEach(file => {
            const filePath = path.join(infoDir, file);
            const content = fs.readFileSync(filePath, 'utf8');
            const fm = parseFrontMatter(content);
            const storyMain = fm.storyMain;
            const storySub = fm.storySub;
            const category = fm.category;
            const storyInfoIndex = content.replace(FRONT_MATTER_REG, '').trim();
            const storyIndex = storyInfoIndex ? JSON.parse(storyInfoIndex) : [];
            for (let i = 0; i < storyIndex.length; i++) {
                const index = storyIndex[storyIndex.length - 1 - i];
                const titleMain = index.titleMain;
                const titleSub = index.titleSub;
                const date = index.date;
                const author = index.author;
                const parseDateText = date.replace(/\s+/, 'T');
                const time = new Date(parseDateText).getTime() || 0;
                const yearMonth = String(parseDateText).slice(0, 7);
                if (category !== 'Short' && i >= 3 && yearMonth !== currentMonth) {
                    break;
                }
                const url = '/story/' + encodeURIComponent(storyMain) + '/' + encodeURIComponent(titleMain) + '/';

                timeline.push({
                    storyMain, storySub, titleMain, titleSub, author, date, time, yearMonth, url
                });
            }
        });

        const sortedList = timeline.sort((a, b) => b.time - a.time);
        res.json(sortedList);
    } catch (err) {
        console.error('查询Story失败', err);
        res.status(500).json({error: 'no story'});
    }
});

app.get('/api/story/content', async (req, res) => {
    try {
        const {story, title} = req.query;
        const filePath = path.join(storyDir, story, `${title}.md`);
        const mdText = await fs.promises.readFile(filePath, 'utf8');
        const fm = parseFrontMatter(mdText);
        const content = mdText.replace(FRONT_MATTER_REG, '');
        res.json({
            story: fm.story || '', title: fm.title || '', author: fm.author || '', date: fm.date || '', content: content
        });
    } catch (err) {
        console.error('查询Story Content失败', err);
        res.status(500).json({error: 'failed'});
    }
});

app.get('/api/story/list', async (req, res) => {
    try {
        const storyInfoDir = path.join(storyDir, 'info');
        const files = await fs.promises.readdir(storyInfoDir);
        const storyList = await Promise.all(files.filter(file => file.endsWith('.md')).map(async file => {
            const content = await fs.promises.readFile(path.join(storyInfoDir, file), 'utf8');
            const fm = parseFrontMatter(content);
            return {
                storyMain: fm.storyMain,
                storySub: fm.storySub,
                count: fm.count,
                latestTitle: fm.latestTitle,
                latestDate: fm.latestDate,
                author: fm.author
            };
        }));
        res.json(storyList);
    } catch (err) {
        console.error('查询Story List失败', err);
        res.status(500).json({error: 'failed'});
    }
});

app.get('/api/story/index', async (req, res) => {
    try {
        const {story} = req.query;
        const storyInfoPath = path.join(storyDir, 'info', `${story}.md`);
        const content = await fs.promises.readFile(storyInfoPath, 'utf8');
        const fm = parseFrontMatter(content);
        const indexContent = content.replace(FRONT_MATTER_REG, '').trim();
        const storyIndex = indexContent ? JSON.parse(indexContent) : [];

        res.json({
            storyMain: fm.storyMain,
            storySub: fm.storySub,
            count: fm.count,
            latestTitle: fm.latestTitle,
            latestDate: fm.latestDate,
            author: fm.author,
            index: storyIndex
        });
    } catch (err) {
        console.error('查询Story Index失败', err);
        res.status(500).json({error: 'failed'});
    }
});

app.post('/api/admin/story/add', async (req, res) => {
    try {
        const {storyMain, storySub, titleMain, titleSub, author, dateTime, content} = req.body;
        const story = storySub ? `${storyMain} - ${storySub}` : storyMain;
        const title = titleSub ? `${titleMain} - ${titleSub}` : titleMain;
        const filePath = path.join(storyDir, storyMain, `${titleMain}.md`);
        const storyInfoPath = path.join(storyDir, 'info', `${storyMain}.md`);
        const storyInfo = fs.existsSync(storyInfoPath) ? await fs.promises.readFile(storyInfoPath, 'utf8') : '';
        const storyInfoIndex = storyInfo.replace(FRONT_MATTER_REG, '').trim();
        const storyIndex = storyInfoIndex ? JSON.parse(storyInfoIndex) : [];
        const index = storyIndex.find(index => index.titleMain === titleMain);
        if (index) {
            index.titleSub = titleSub;
            index.author = author;
            index.date = dateTime;
        } else {
            storyIndex.push({
                titleMain: titleMain, titleSub: titleSub, author: author, date: dateTime,
            });
        }
        const cleanContent = (content || '')
            .replace(/\r\n/g, '\n')
            .replace(/\r/g, '\n')
            .replace(/\uFEFF/g, '')
            .replace(/&nbsp;/g, ' ')
            .split('\n')
            .map(line => line
                .replace(/^[\s　]+/, '')
                .replace(/[\s　]+$/, '')
            )
            .filter(line => line !== '')
            .map(line => `　　${line}`)
            .join('\n');
        const infoMarkdown = `---\nstoryMain: ${storyMain}\nstorySub: ${storySub}\ncount: ${storyIndex.length}\nlatestTitle: ${title}\nlatestDate: ${dateTime}\nauthor: ${author}\n---\n${JSON.stringify(storyIndex, null, 4)}\n`;
        const markdown = `---\nstory: ${story}\ntitle: ${title}\nauthor: ${author}\ndate: ${dateTime}\n---\n${cleanContent}\n`;

        await fs.promises.writeFile(storyInfoPath, infoMarkdown, 'utf8');
        await fs.promises.mkdir(path.dirname(filePath), {recursive: true});
        await fs.promises.writeFile(filePath, markdown, 'utf8');
        res.json({message: 'success'});
    } catch (err) {
        console.error('新增Story失败', err);
        res.status(500).json({error: 'failed'});
    }
});

function parseFrontMatter(content) {
    const match = content.match(FRONT_MATTER_REG);
    const fm = {
        story: '',
        storyMain: '',
        storySub: '',
        title: '',
        titleMain: '',
        titleSub: '',
        author: '',
        date: '',
        category: '',
        count: '0',
        latestTitle: '',
        latestDate: ''
    };
    if (match) {
        match[1].split(/\r?\n/).forEach(line => {
            const m = line.match(FRONT_MATTER_LINE_REG);
            if (m) {
                fm[m[1].trim()] = m[2].trim();
            }
        });
    }
    return fm;
}

app.listen(PORT, '127.0.0.1', () => {
    console.log(`Server running on http://127.0.0.1:${PORT}`);
});