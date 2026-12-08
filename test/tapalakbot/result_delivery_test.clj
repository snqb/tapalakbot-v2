(ns tapalakbot.result-delivery-test
  (:require [cheshire.core :as json]
            [clj-harness.telegram :as tg]
            [clojure.string :as str]
            [clojure.test :refer [deftest is]]
            [tapalakbot.result-delivery :as delivery]
            [tapalakbot.result-pages :as pages])
  (:import [com.sun.net.httpserver HttpServer HttpHandler]
           [java.net InetSocketAddress]
           [java.net.http HttpTimeoutException]))

(defn- cards [n]
  (mapv (fn [i]
          {:id i :title (str "Товар " i) :price 10000 :currency "KGS"
           :platform :lalafo :url (str "https://lalafo.kg/bishkek/ads/item-id-" i)
           :image (str "https://img.example/" i ".jpg")})
        (range 1 (inc n))))

(deftest controls-offer-only-available-page-directions
  (let [alert {"text" "🔔" "callback_data" "alert:owned"}
        context {:cards (cards 1) :alert-keyboard {"inline_keyboard" [[alert]]}}
        rows #(get (delivery/results-keyboard "cursor" %) "inline_keyboard")]
    (is (= [[{"text" "Порядок" "callback_data" "order:cursor"} alert]] (rows context)))
    (is (= [[alert]] (get (delivery/results-keyboard nil context) "inline_keyboard")))
    (is (= [{"text" "Дальше →" "callback_data" "page:cursor"}]
           (first (rows (assoc context :has-next? true)))))
    (is (= [{"text" "← Назад" "callback_data" "back:cursor"}]
           (first (rows (assoc context :has-back? true)))))
    (is (= ["back:cursor" "page:cursor"]
           (mapv #(get % "callback_data")
                 (first (rows (assoc context :has-back? true :has-next? true))))))))

(deftest menu-exposes-available-sort-modes
  (let [context {:sort-menu? true :cards (cards 3)}
        labels #(mapv (fn [row] (mapv (fn [btn] (get btn "text")) row))
                      (get (delivery/results-keyboard "view" %) "inline_keyboard"))]
    (is (= [["Свернуть"] ["✓ Цена ↑" "Цена ↓"] ["По соответствию"]]
           (labels context)))
    (is (= [["Свернуть"] ["Цена ↑" "Цена ↓"] ["По соответствию" "✓ По рекомендации"]]
           (labels (-> context (assoc-in [:cards 2 :recommendation] {:position 1})
                       (assoc :sort-mode :recommended)))))))

(deftest legacy-send-returns-confirmed-message-identity
  (with-redefs [delivery/send-rich! (fn [& _] {"ok" false})
                tg/send-message (fn [& _] {"ok" true "result" {"message_id" 37}})]
    (let [result (delivery/send-reply! 42 {:cards (cards 1)} {})]
      (is (= {"message_id" 37} (:message result)))
      (is (= :legacy (:representation result)))
      (is (:complete? result)))))

(deftest failed-sends-are-not-reported-as-success
  (with-redefs [delivery/send-rich! (fn [& _] {"ok" false})
                tg/send-message (fn [& _] nil)]
    (is (= :unknown (:status (delivery/send-reply! 42 {:cards (cards 1)} {}))))))


(deftest cards-send-one-text-only-rich-message-without-intro
  (let [sent (atom [])
        intros (atom [])
        source (cards 12)]
    (with-redefs [tg/send-md (fn [& args] (swap! intros conj args))
                  delivery/send-rich!
                  (fn [_ html keyboard thread-id]
                    (swap! sent conj {:html html :keyboard keyboard :thread-id thread-id})
                    {"message_id" 2})]
      (delivery/send-reply! 42 {:intro "Подборка" :cards source}
                            {:thread-id 17 :keyboard {"inline_keyboard" []}}))
    (is (empty? @intros))
    (is (= 1 (count @sent)))
    (is (every? #(str/includes? (:html (first @sent)) (:url %)) source))
    (is (not (str/includes? (:html (first @sent)) "<img")))
    (is (= 17 (:thread-id (first @sent))))))

(deftest legacy-fallback-pages-at-intact-card-boundaries
  (let [sent (atom [])
        source (mapv #(update % :title str (apply str (repeat 300 "x"))) (cards 20))
        context {:result-group :possible :group-start 1 :pool-count (count source)}
        confirmed (atom nil)]
    (with-redefs [delivery/send-rich! (fn [& _] {"ok" false})
                  tg/send-message (fn [_ text & options]
                                    (swap! sent conj {:text text :options (apply hash-map options)})
                                    {"message_id" (count @sent)})]
      (is (:complete? (delivery/send-reply!
                      42 {:cards source} {:cursor-id "legacy" :context context
                                          :on-delivered #(reset! confirmed %)}))))
    (is (= 1 (count @sent)))
    (is (= :legacy (:representation @confirmed)))
    (is (< 0 (count (:cards @confirmed)) (count source)))
    (is (= (:content @confirmed) (:text (first @sent))))
    (is (= "page:legacy"
           (get-in (first @sent) [:options :reply_markup "inline_keyboard" 0 0 "callback_data"])))
    (loop [offset 0 delivered []]
      (if (= offset (count source))
        (is (= source delivered))
        (let [{:keys [cards content next-offset]} (pages/page source :legacy context offset)]
          (is (seq cards))
          (is (<= (alength (.getBytes ^String content "UTF-8")) 4096))
          (is (str/includes? content "С оговорками"))
          (is (every? #(str/includes? content (:url %)) cards))
          (recur next-offset (into delivered cards)))))))

(deftest empty-results-keep-intro-and-controls
  (let [sent (atom [])
        keyboard {"inline_keyboard" [[{"text" "🔔" "callback_data" "alert:token"}]]}]
    (with-redefs-fn
      {#'tg/call (fn [method body & _]
                   (swap! sent conj {:method method :body body})
                   {"ok" true "result" {"message_id" (count @sent)}})
       #'delivery/send-rich! (fn [_ html markup thread-id]
                               (swap! sent conj {:method "sendRichMessage"
                                                 :body {"rich_message" {"html" html}
                                                        "reply_markup" markup
                                                        "message_thread_id" thread-id}})
                               {"message_id" 2})}
      #(delivery/send-reply! 42 {:intro "Уточните запрос" :cards []}
                             {:keyboard keyboard :thread-id 17}))
    (is (= ["sendRichMessage" "sendRichMessage"] (mapv :method @sent)))
    (is (= "Уточните запрос" (get-in @sent [0 :body "rich_message" "markdown"])))
    (is (= keyboard (get-in @sent [1 :body "reply_markup"])))
    (is (every? #(= 17 (get-in % [:body "message_thread_id"])) @sent))))

(deftest rich-http-boundary-distinguishes-rejection-from-unknown
  (let [requests (atom [])
        fallback (atom [])
        server (HttpServer/create (InetSocketAddress. "127.0.0.1" 0) 0)]
    (.createContext server "/telegram/sendRichMessage"
                    (reify HttpHandler
                      (handle [_ exchange]
                        (let [body (json/parse-string (slurp (.getRequestBody exchange)))
                              n (count (swap! requests conj body))
                              text (if (= n 1)
                                     "{\"ok\":true,\"result\":{\"message_id\":7}}"
                                     "{\"ok\":false,\"description\":\"unsupported\"}")
                              bytes (.getBytes text "UTF-8")]
                          (.sendResponseHeaders exchange (if (= n 1) 200 400) (alength bytes))
                          (with-open [out (.getResponseBody exchange)] (.write out bytes))))))
    (.start server)
    (try
      (with-redefs-fn
        {#'delivery/credentials (fn [] {:token "test"
                                         :proxy (str "http://127.0.0.1:"
                                                     (.getPort (.getAddress server)) "/telegram")})
         #'tg/send-message (fn [& args] (swap! fallback conj args) {"message_id" 8})}
        (fn []
          (let [keyboard {"inline_keyboard" [[{"text" "🔔" "callback_data" "alert:test"}]]}
                options {:keyboard keyboard :thread-id 17}]
            (is (:complete? (delivery/send-reply! 42 {:cards (cards 1)} options)))
            (is (:complete? (delivery/send-reply! 42 {:cards (cards 1)} options)))
            (is (= 1 (count @fallback)))
            (is (= keyboard (get (first @requests) "reply_markup")))
            (is (= 17 (get (first @requests) "message_thread_id")))
            (is (str/includes? (get-in (first @requests) ["rich_message" "html"])
                               (:url (first (cards 1)))))
            (with-redefs-fn
              {#'delivery/send-request (fn [_] (throw (HttpTimeoutException. "lost")))}
              #(is (= :unknown (:status (delivery/send-reply! 42 {:cards (cards 1)} options)))))
            (is (= 1 (count @fallback))))))
      (finally (.stop server 0)))))
