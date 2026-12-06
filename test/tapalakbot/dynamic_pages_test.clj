(ns tapalakbot.dynamic-pages-test
  (:require [clojure.test :refer [deftest is]]
            [clojure.string :as str]
            [tapalakbot.render :as render]
            [tapalakbot.result-store :as store]))

(defn- dense-card [id]
  {:id id :result-index id :title (str "Планшет " id)
   :price (+ 1000 id) :currency "KGS" :price-kgs (+ 1000 id)
   :desc "Экран работает. На корпусе царапины. В комплекте зарядка."
   :params (into {} (for [n (range 16)]
                     [(str "Параметр " n) (apply str (repeat 30 "Подробное значение "))]))
   :url (str "https://lalafo.kg/ad/" id)
   :image (str "https://img.example/" id ".jpg")
   :decision {:fit :direct :warnings []}})

(defn- consume-pages [owner cursor opts]
  (loop [cursor cursor collected [] pages []]
    (if-let [{:keys [cards] :as page} (store/prepare-result-view! owner cursor 101 :next)]
      (do
        (is (seq cards) "a successful page advances the cursor")
        (is (< (count collected) 80) "pagination terminates")
        (is (< (alength (.getBytes (render/render-results-rich cards opts) "UTF-8")) 32768))
        (is (store/finish-result-view! page true))
        (if (and (seq cards) (< (count collected) 80))
          (recur (:cursor-id page) (into collected cards) (conj pages page))
          {:cursor cursor :cards collected :pages pages}))
      {:cursor cursor :cards collected :pages pages})))

(deftest dense-results-survive-first-next-and-sort-without-loss
  (with-redefs [store/result-pools (atom {})]
    (let [cards (mapv dense-card (range 1 46))
          opts {:pool-count 45 :sort-mode :price-asc}
          first-page (render/result-page cards opts)
          cursor (store/cache-result-pool! "owner" "планшет" cards (count first-page) opts)]
      (store/bind-result-message! "owner" cursor 101 :rich)
      (is (= 5 (count first-page)))
      (is (nil? (store/prepare-result-view! "foreign" cursor 101 :next)))
      (let [rest-pages (consume-pages "owner" cursor opts)]
        (is (= (mapv :id cards) (mapv :id (into first-page (:cards rest-pages)))))
        (is (= (range (inc (count first-page)) 46)
               (mapcat (fn [{:keys [start cards]}] (range start (+ start (count cards))))
                       (:pages rest-pages))))
        (let [sorted (store/prepare-result-view! "owner" (:cursor rest-pages) 101 {:sort :price-desc})
              _ (is (store/finish-result-view! sorted true))
              remainder (consume-pages "owner" (:cursor-id sorted) (assoc opts :sort-mode :price-desc))
              delivered (into (:cards sorted) (:cards remainder))]
          (is (nil? (store/prepare-result-view! "owner" cursor 101 :next)))
          (is (= (vec (range 45 0 -1)) (mapv :id delivered)))
          (is (= (vec (range 1 46)) (mapv :result-index delivered)))
          (is (= 45 (count (distinct (map :url delivered)))))
          (is (every? #(str/includes? (:desc %) "царапины") delivered)))))))

(deftest back-restores-actual-delivered-ranges-not-a-fixed-five-item-offset
  (with-redefs [store/result-pools (atom {})]
    (let [cards (mapv (fn [id url-size currency]
                        (assoc (dense-card id) :currency currency :url
                               (str "https://lalafo.kg/ad/" id "/" (apply str (repeat url-size "a")))))
                      (range 1 10) [12000 10000 14000 5000 5000 16000 4000 4000 4000]
                      ["KGS" "KGS" "USD" "USD" "USD" "KGS" "USD" "KGS" "KGS"])
          opts {:pool-count (count cards) :sort-mode :price-asc}
          first-page (render/result-page cards opts)
          cursor (store/cache-result-pool! "owner" "планшет" cards (count first-page) opts)]
      (store/bind-result-message! "owner" cursor 101 :rich)
      (let [remaining (consume-pages "owner" cursor opts)
            delivered-pages (into [first-page] (map :cards (:pages remaining)))]
        (is (= [2 3 4] (mapv count delivered-pages)))
        (is (= (mapv :id cards) (mapv :id (mapcat identity delivered-pages))))
        (doseq [[page heading expected-money]
                (map vector delivered-pages
                     ["сом" "USD" "Цена"]
                     [["1 001" "1 002"]
                      ["1 003" "1 004" "1 005"]
                      ["1 006 сом" "1 007 USD" "1 008 сом" "1 009 сом"]])]
          (let [html (render/render-results-rich page opts)
                cells (map second (re-seq #"<td\b[^>]*>(.*?)</td>" html))
                money (mapv #(-> % (str/replace #"<[^>]*>" "")
                                   (str/replace "\u202f" " "))
                            (take-nth 2 (rest cells)))]
            (is (str/includes? html (str heading "</th>")))
            (is (= expected-money money))))
        (loop [cursor (:cursor remaining) current (peek delivered-pages)
               previous (reverse (butlast delivered-pages))]
          (when-let [expected (first previous)]
            (let [menu (store/prepare-result-view! "owner" cursor 101 :sort-menu)
                  _ (is (= (mapv :url current) (mapv :url (:cards menu))))
                  _ (is (store/finish-result-view! menu true))
                  closed (store/prepare-result-view! "owner" (:cursor-id menu) 101 :sort-close)
                  _ (is (= (:cards menu) (:cards closed)))
                  _ (is (store/finish-result-view! closed true))
                  back (store/prepare-result-view! "owner" (:cursor-id closed) 101 :back)]
              (is (= (mapv :id expected) (mapv :id (:cards back))))
              (is (= (mapv :url expected) (mapv :url (:cards back))))
              (is (store/finish-result-view! back true))
              (recur (:cursor-id back) expected (next previous)))))))))
