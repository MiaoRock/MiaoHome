async function loadProjects(heading) {
    try {
        let projects;
        if (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
            projects = [
                {url: '/shanghai/', title: '上海 · 亲子旅行手册'},
                {url: '/nanjing/', title: '南京 · 双人慢游计划'},
                {url: '/xian/', title: '西安 · 双人慢游计划'}
            ];
        } else {
            const response = await fetch(window.APP_CONFIG.API_BASE + '/api/projects');
            if (!response.ok) {
                console.error('加载项目列表失败', 'HTTP ' + response.status);
                return;
            }
            projects = await response.json();
        }
        if (!projects.length) return;
        const list = document.createElement('div');
        list.className = 'site-list';
        for (const project of projects) {
            const link = document.createElement('a');
            link.href = new URL(project.url, 'https://rockmiao.com').href;
            link.textContent = project.title;
            link.target = '_blank';
            list.appendChild(link);
        }
        heading.after(list);
        heading.hidden = false;
    } catch (error) {
        console.error('加载项目列表失败', error);
    }
}

async function loadInfo() {
    fetch('/static/info.html')
        .then(res => res.text())
        .then(html => {
            const sidebar = document.getElementById('miao-info');
            if (!sidebar) return;
            sidebar.innerHTML = html;
            return loadProjects(sidebar.querySelector('#project-heading'));
        })
        .catch(err => console.error(err));
}

loadInfo();