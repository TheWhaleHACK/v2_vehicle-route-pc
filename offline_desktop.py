"""File and city selector for the local routing engine."""

from collections import Counter
from pathlib import Path
from queue import Empty, Queue
from threading import Thread
import tkinter as tk
from tkinter import filedialog, messagebox, ttk
import webbrowser

from offline_routing import (
    ROOT, build_graph, export_routes, graph_folder, json_file,
    place_key, resolve_place, route_from_graph, route_path,
)


class RoutingWindow:
    def __init__(self, root, cache):
        self.root = root
        self.cache = cache
        self.graph = None
        self.places = []
        self.city_labels = {}
        self.messages = Queue()
        self.busy = False

        root.title("Офлайн-маршруты OpenStreetMap")
        root.minsize(630, 290)
        root.protocol("WM_DELETE_WINDOW", self.close)
        content = ttk.Frame(root, padding=18)
        content.pack(fill="both", expand=True)
        content.columnconfigure(0, weight=1)
        content.columnconfigure(1, weight=1)

        ttk.Label(content, text="Дорожная сеть OpenStreetMap", font=("", 14, "bold")).grid(
            row=0, columnspan=2, sticky="w")
        self.pick = ttk.Button(content, text="Загрузить файлы .osm.pbf", command=self.choose_files)
        self.pick.grid(row=1, columnspan=2, sticky="w", pady=(8, 12))

        self.origin = self.city_field(content, "Откуда", 0)
        self.destination = self.city_field(content, "Куда", 1)
        self.calculate = ttk.Button(content, text="Построить и открыть в планировщике", command=self.calculate_routes)
        self.calculate.grid(row=4, columnspan=2, sticky="w", pady=(13, 10))
        self.status = tk.StringVar(value="Выберите один или несколько файлов, покрывающих нужные дороги.")
        ttk.Label(content, textvariable=self.status, wraplength=590).grid(row=5, columnspan=2, sticky="ew")
        root.after(100, self.poll)

        try:
            self.use_graph(graph_folder(cache))
        except (OSError, ValueError):
            self.controls()

    def city_field(self, content, title, column):
        ttk.Label(content, text=title).grid(row=2, column=column, sticky="w", padx=(0, 8))
        field = ttk.Combobox(content, width=30)
        field.grid(row=3, column=column, sticky="ew", padx=(0, 8))
        field.bind("<KeyRelease>", lambda event: self.filter_choices(field))
        field.bind("<FocusIn>", lambda event: self.filter_choices(field))
        return field

    def use_graph(self, graph):
        places = json_file(graph / "places.json")
        counts = Counter(place_key(city["name"]) for city in places)
        labels = {}
        for city in places:
            name = city["name"]
            if counts[place_key(name)] > 1:
                name = f"{name} ({city['lat']:.4f}, {city['lon']:.4f}; {city['id']})"
            labels[name] = city
        self.graph, self.places, self.city_labels = graph, places, labels
        first = next(iter(labels))
        last = next(reversed(labels))
        for field, preferred, fallback in ((self.origin, "Екатеринбург", first), (self.destination, "Омск", last)):
            default = next((name for name, city in labels.items()
                            if city["name"] == preferred and city["kind"] == "city"), fallback)
            field.set(default)
            field["values"] = tuple(labels)[:60]
        self.status.set(f"Дорожная сеть готова. Населённых пунктов: {len(places):,}.".replace(",", " "))
        self.controls()

    def filter_choices(self, field):
        query = place_key(field.get())
        matches = []
        for label, place in self.city_labels.items():
            if not query or any(query in place_key(word) for word in (label, *place["aliases"])):
                matches.append(label)
                if len(matches) == 60:
                    break
        field["values"] = matches

    def controls(self):
        self.pick.state(["disabled"] if self.busy else ["!disabled"])
        state = "normal" if self.graph and not self.busy else "disabled"
        self.origin.configure(state=state)
        self.destination.configure(state=state)
        self.calculate.configure(state=state)

    def task(self, operation, done):
        self.busy = True
        self.controls()

        def run():
            try:
                self.messages.put(("done", (done, operation())))
            except Exception as error:
                self.messages.put(("error", str(error)))

        Thread(target=run, daemon=True).start()

    def choose_files(self):
        files = filedialog.askopenfilenames(parent=self.root, title="Данные OpenStreetMap",
                                            filetypes=[("OpenStreetMap PBF", "*.osm.pbf")])
        if not files:
            return
        self.status.set("Открываю файлы…")
        report = lambda text: self.messages.put(("status", text))
        self.task(lambda: build_graph(self.cache, files, report), self.use_graph)

    def place_id(self, field):
        query = field.get().strip()
        city = self.city_labels.get(query) or resolve_place(self.places, query)
        return str(city["id"])

    def calculate_routes(self):
        try:
            start = self.place_id(self.origin)
            end = self.place_id(self.destination)
            if start == end:
                raise ValueError("Выберите разные пункты отправления и прибытия.")
        except ValueError as error:
            messagebox.showerror("Выбор городов", str(error), parent=self.root)
            return
        self.status.set("Ищу маршруты по загруженной сети…")
        graph = self.graph

        def run():
            bundle = route_from_graph(graph, start, end)
            path = route_path(bundle)
            export_routes(path, bundle)
            return path.stem, len(bundle["routes"])

        self.task(run, self.open_planner)

    def open_planner(self, result):
        key, count = result
        uri = (ROOT / "planner.html").as_uri() + "?osm=" + key
        webbrowser.open(uri)
        self.status.set(f"Найдено маршрутов: {count}. Сравнение открыто в браузере.")

    def poll(self):
        while True:
            try:
                action, value = self.messages.get_nowait()
            except Empty:
                break
            if action == "status":
                self.status.set(value)
                continue
            self.busy = False
            self.controls()
            if action == "done":
                callback, result = value
                callback(result)
            else:
                self.status.set(value)
                messagebox.showerror("Офлайн-маршруты", value, parent=self.root)
        self.root.after(100, self.poll)

    def close(self):
        if self.busy:
            messagebox.showinfo("Идёт расчёт", "Дождитесь окончания подготовки сети или поиска маршрутов.", parent=self.root)
            return
        self.root.destroy()


def start(cache):
    root = tk.Tk()
    RoutingWindow(root, Path(cache))
    root.mainloop()
